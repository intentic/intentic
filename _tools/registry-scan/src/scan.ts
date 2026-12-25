import { bundleProblem, type ExtensionManifest, ExtensionManifestSchema, extensionIdOf } from "@intentic/extension-manifest";
import { githubRepoOf, type RegistryChecks, type RegistryFacts, type RegistryFile, REGISTRY_TOPIC, resolveSource } from "@intentic/registry";
import type { GithubReader, GithubRepo } from "./github.js";

// Scans GitHub for a topic and proposes pull requests against the registry repo; nothing merges automatically and
// nobody logs in. `facts` overwrites nightly, `proposals` are one pull request per listing, `warnings` are for a human
// to read. Delisting stays manual: a repo back from private returns to its listing, not a deletion.

// Repo-root manifest path; a subdirectory manifest is real but undiscoverable, listed by hand instead.
const MANIFEST_PATH = "intentic-extension.json";

export interface ListingProposal {
    /** owner/repo the manifest was read from. */
    repo: string;
    /** The row to add to the curated file, verbatim. */
    entry: {
        name: string;
        kind: "extension";
        trust: "listed";
        title?: string;
        description?: string;
        category?: string;
        version: string;
        logo?: string;
        icon?: string;
        source: { source: "github"; repo: string; sha: string };
    };
}

export interface ScanResult {
    facts: RegistryFacts;
    proposals: ListingProposal[];
    warnings: string[];
}

// The registry's already-listed view of one GitHub-hosted entry: enough to skip re-proposing its repo and to re-derive
// its checks at the exact commit it's pinned to.
interface ListedEntry {
    readonly name: string;
    // owner/repo, lowercased; several entries may share one (a monorepo's subdirectories).
    readonly repo: string;
    readonly ref: string | undefined;
    // Subdirectory within the pinned tree holding the manifest; "" means the repo's own root.
    readonly path: string;
}

const listedEntries = (file: RegistryFile): ListedEntry[] =>
    file.plugins.flatMap((plugin) => {
        const install = resolveSource(plugin.source, "", file.metadata?.pluginRoot);
        const repo = githubRepoOf(install);
        return repo === undefined ? [] : [{ name: plugin.name, repo: repo.toLowerCase(), ref: install?.ref, path: install?.path ?? "" }];
    });

interface CommitInspection {
    readonly checks: RegistryChecks;
    readonly manifest?: ExtensionManifest;
}

// Shared inspection for both a new proposal and an existing listing; both read the exact pinned commit, never the
// branch.
const inspectAtSha = async (fullName: string, sha: string, path: string, github: GithubReader): Promise<CommitInspection> => {
    const prefix = path === "" ? "" : `${path.replace(/\/$/u, "")}/`;
    const raw = await github.readFile(fullName, sha, `${prefix}${MANIFEST_PATH}`);
    if (raw === undefined) {
        return { checks: { sha, manifest: `no ${MANIFEST_PATH} at the pinned commit`, bundle: "unchecked" } };
    }
    let parsed: ReturnType<typeof ExtensionManifestSchema.safeParse>;
    try {
        parsed = ExtensionManifestSchema.safeParse(JSON.parse(raw));
    } catch {
        return { checks: { sha, manifest: `${MANIFEST_PATH} is not JSON at the pinned commit`, bundle: "unchecked" } };
    }
    if (!parsed.success) {
        return {
            checks: {
                sha,
                manifest: `does not parse, ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`,
                bundle: "unchecked",
            },
        };
    }
    const engines = parsed.data.engines.intentic;
    if (parsed.data.entry === undefined) {
        return { manifest: parsed.data, checks: { sha, manifest: "ok", bundle: "none", engines } };
    }
    const source = await github.readFile(fullName, sha, `${prefix}${parsed.data.entry}`);
    if (source === undefined) {
        return {
            manifest: parsed.data,
            checks: { sha, manifest: "ok", bundle: `the manifest promises ${parsed.data.entry}, which is not at the pinned commit`, engines },
        };
    }
    return { manifest: parsed.data, checks: { sha, manifest: "ok", bundle: bundleProblem(source) ?? "ok", engines } };
};

// Turns one candidate repo into a proposal or the reason it isn't; keyed by `extensionIdOf(manifest)` (publisher.name)
// so a copied manifest collides with whoever holds the name in `claimed` (name → where from) instead of squatting it.
const propose = async (repo: GithubRepo, github: GithubReader, claimed: ReadonlyMap<string, string>): Promise<ListingProposal | string> => {
    if (repo.archived) {
        return `${repo.fullName}: archived`;
    }
    // Must resolve to a real commit; an uninstallable listing isn't worth proposing.
    const sha = await github.headSha(repo.fullName, repo.defaultBranch);
    if (sha === undefined) {
        return `${repo.fullName}: no commit found on ${repo.defaultBranch}`;
    }
    const { checks, manifest } = await inspectAtSha(repo.fullName, sha, "", github);
    if (manifest === undefined) {
        return `${repo.fullName}@${sha}: ${checks.manifest}`;
    }
    if (checks.bundle !== "ok" && checks.bundle !== "none") {
        return `${repo.fullName}@${sha}: the bundle ${checks.bundle}`;
    }
    const id = extensionIdOf(manifest);
    const claimedBy = claimed.get(id);
    if (claimedBy !== undefined) {
        return `${repo.fullName}: claims ${id}, which is already ${claimedBy}`;
    }
    const description = manifest.description ?? repo.description;
    return {
        repo: repo.fullName,
        entry: {
            name: id,
            kind: "extension",
            trust: "listed",
            // Said as the manifest says it, so a listing and the same extension installed read alike; the repository's
            // own line stands in for a manifest that has none.
            ...(manifest.title !== undefined ? { title: manifest.title } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(manifest.category !== undefined ? { category: manifest.category } : {}),
            version: manifest.version,
            // Taken from the manifest so the two copies can't disagree; a human still reviews it in the pull request.
            ...(manifest.logo !== undefined ? { logo: manifest.logo } : {}),
            ...(manifest.icon !== undefined ? { icon: manifest.icon } : {}),
            source: { source: "github", repo: repo.fullName, sha },
        },
    };
};

export const scanRegistry = async (file: RegistryFile, github: GithubReader, scannedAt: string): Promise<ScanResult> => {
    const listed = listedEntries(file);
    const warnings: string[] = [];

    const found = await github.searchByTopic(REGISTRY_TOPIC);
    const foundByRepo = new Map(found.map((repo) => [repo.fullName.toLowerCase(), repo]));

    // Keep facts for every listed entry even when topic search misses it.
    const entries: RegistryFacts["entries"] = [];
    for (const entry of listed) {
        const repo = foundByRepo.get(entry.repo) ?? (await github.getRepo(entry.repo));
        if (repo === undefined) {
            warnings.push(`${entry.name}: source repo ${entry.repo} is gone or no longer readable, listing may need review`);
            continue;
        }
        if (repo.archived) {
            warnings.push(`${entry.name}: source repo ${entry.repo} is archived`);
        }
        // What an installer would find at the entry's pinned commit, by the bundle rule the daemon's readiness check uses.
        // Not a trust verdict, only whether the pinned thing loads.
        const checks = entry.ref === undefined ? undefined : (await inspectAtSha(repo.fullName, entry.ref, entry.path, github)).checks;
        // Failing checks also warn the maintainer; "none" (daemon-only) and "unchecked" aren't failures.
        if (checks !== undefined && checks.manifest !== "ok") {
            warnings.push(`${entry.name}: at the pinned commit, ${checks.manifest}`);
        } else if (checks !== undefined && checks.bundle !== "ok" && checks.bundle !== "none") {
            warnings.push(`${entry.name}: at the pinned commit, the bundle ${checks.bundle}`);
        }
        entries.push({ name: entry.name, stars: repo.stars, pushedAt: repo.pushedAt, ...(checks !== undefined ? { checks } : {}) });
    }

    // Proposes only repos the topic found that aren't already listed; sequential to dodge GitHub's secondary rate
    // limit.
    const proposals: ListingProposal[] = [];
    const listedRepos = new Set(listed.map((entry) => entry.repo));
    // Every listing's name, on GitHub or not, and each one this scan proposes: two proposals of one name would share a branch.
    const claimed = new Map(file.plugins.map((plugin) => [plugin.name, "listed from another source"]));
    for (const entry of listed) {
        claimed.set(entry.name, `listed from ${entry.repo}`);
    }
    for (const repo of found) {
        if (listedRepos.has(repo.fullName.toLowerCase())) {
            continue;
        }
        const outcome = await propose(repo, github, claimed);
        if (typeof outcome === "string") {
            warnings.push(outcome);
            continue;
        }
        proposals.push(outcome);
        claimed.set(outcome.entry.name, `proposed from ${repo.fullName}`);
    }

    // Sorted so the generated file's diff shows only the facts that changed, not a reshuffled row order.
    entries.sort((a, b) => a.name.localeCompare(b.name));
    proposals.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
    return { facts: { scannedAt, entries }, proposals, warnings };
};
