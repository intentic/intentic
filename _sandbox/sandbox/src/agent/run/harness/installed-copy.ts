import { access, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isMissing } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { extensionIdOf, type ExtensionManifest } from "@intentic/extension-manifest";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { extensionDir, extensionRootOf, extensionsRoot, readExtensionManifest } from "../../../capabilities/extension-dirs.js";
import { statusPaths } from "../../../git/changes/changes.js";
import { readOnFeed, stoodStillSince } from "../../../git/feed/checkout-feed.js";
import { parseRemote, remoteUrlsOf } from "../../../git/remote/remote-urls.js";
import { discoverRepos } from "../../../workspace/layout/repo-discovery.js";

// Installed and baked extension copies run live, outside the conversation's landing path.
// The notice identifies the copy and its source checkout, once per copy per turn.

const INSTALLED = /(?:^|\/)\.intentic\/local\/extensions\/([^/]+)\//;
// An update's staging clone and the version it keeps one step back are copies of the same install.
const SIDE_COPY = /^\.(.+)\.(?:cloning|previous)$/;

type CopyHit = { readonly kind: "installed"; readonly dir: string } | { readonly kind: "baked"; readonly name: string };

// Which running copy a written path is in, by the path alone: relative or absolute, in a worktree or the main tree.
export const installedCopyOf = (file: string, bakedRoot: string | undefined): CopyHit | undefined => {
    const path = file.replaceAll("\\", "/");
    const installed = INSTALLED.exec(path);
    if (installed !== null) {
        const dir = installed[1] as string;
        return { kind: "installed", dir: SIDE_COPY.exec(dir)?.[1] ?? dir };
    }
    const baked = bakedRoot === undefined || bakedRoot === "" ? undefined : `${bakedRoot.replace(/\/+$/, "")}/`;
    if (baked !== undefined && isAbsolute(path) && path.startsWith(baked)) {
        const name = path.slice(baked.length).split("/")[0];
        return name === undefined || name === "" ? undefined : { kind: "baked", name };
    }
    return undefined;
};

// What the note says about the copy; every field but the id is best-effort.
interface CopyFacts {
    // The manifest id, e.g. intentic.deployments; the directory name when the manifest can't be read.
    readonly id: string;
    // What `extension dev` takes: the manifest's own name, e.g. deployments.
    readonly short: string;
    readonly url?: string | undefined;
    readonly ref?: string | undefined;
    // Workspace-relative directory holding the extension's source, when this workspace has one.
    readonly source?: string | undefined;
}

const code = (text: string): string => `\`${text}\``;
const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const installedCopyNote = (display: string, how: string, hit: CopyHit, facts: CopyFacts, bakedRoot?: string): string => {
    if (hit.kind === "baked") {
        const where = `${(bakedRoot ?? "").replace(/\/+$/, "")}/${hit.name}`;
        return [
            `${capitalized(how)} changed ${code(display)}, which is in ${facts.id} as baked into the sandbox image (${code(where)}). ` +
                `A change here is never reviewed or landed, and the next image update replaces it.`,
            facts.source === undefined
                ? `Its source is ${code(`_extensions/${hit.name}`)} in the intentic repository, which this workspace has no checkout of.`
                : `Its source is ${code(facts.source)}; it reaches this sandbox with the next sandbox release.`,
        ].join("\n");
    }
    const install = `.intentic/local/extensions/${hit.dir}`;
    const origin =
        facts.url === undefined ? "" : `, the sandbox's clone of ${facts.url}${facts.ref === undefined ? "" : ` at ${facts.ref.slice(0, 7)}`}`;
    const source =
        facts.source === undefined
            ? `No checkout of it is in this workspace. A clone created inside this conversation does not land with its work.`
            : `Its source checkout is ${code(facts.source)}. The ${code(`extension dev ${facts.short}`)} command runs that checkout's built bundle; ` +
              `${code(`extension dev ${facts.short} --off`)} returns to the installed version.`;
    return [
        `${capitalized(how)} changed ${code(display)}, which is in the installed copy of ${facts.id} (${code(install)}${origin}). ` +
            `Every conversation runs this copy live: nothing in it is reviewed or landed, and the extension's next update replaces it.`,
        source,
    ].join("\n");
};

interface InstalledCopyDeps {
    // The workspace root as the daemon sees it, where installs live and source checkouts are looked for.
    readonly root: string;
    readonly bakedRoot: () => string | undefined;
    readonly capabilities: () => Promise<readonly Capability[]>;
    // The name the model is told, relative to the tree; undefined for a file outside it.
    readonly relative: (file: string) => string | undefined;
}

const exists = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

const sameProject = (left: string, right: string): boolean => {
    const a = parseRemote(left);
    const b = parseRemote(right);
    return a !== undefined && b !== undefined && a.host === b.host && a.project.toLowerCase() === b.project.toLowerCase();
};

// The workspace repo whose remote is the install's own, `extensions/` first since that is where they are kept.
const checkoutOf = async (root: string, url: string): Promise<string | undefined> => {
    const repos = (await discoverRepos(root)).toSorted((a, b) => Number(!a.startsWith("extensions/")) - Number(!b.startsWith("extensions/")));
    for (const repo of repos) {
        if ((await remoteUrlsOf(join(root, repo), defaultGit)).some((remote) => sameProject(remote, url))) {
            return repo;
        }
    }
    return undefined;
};

const named = (manifest: ExtensionManifest | undefined, fallback: string): Pick<CopyFacts, "id" | "short"> =>
    manifest === undefined ? { id: fallback, short: fallback.replace(/^intentic-/, "") } : { id: extensionIdOf(manifest), short: manifest.name };

const factsOf = async (deps: InstalledCopyDeps, hit: CopyHit): Promise<CopyFacts> => {
    if (hit.kind === "baked") {
        // a copy whose manifest cannot be read is named by its folder (named), and the note still goes out
        const manifest = await readExtensionManifest(join(deps.bakedRoot() ?? "", hit.name)).catch(() => undefined);
        const repos = await discoverRepos(deps.root);
        let source: string | undefined;
        for (const repo of ["", ...repos]) {
            const candidate = join(repo, "_extensions", hit.name);
            if (await exists(join(deps.root, candidate, "intentic-extension.json"))) {
                source = candidate;
                break;
            }
        }
        return { ...named(manifest, hit.name), source };
    }
    const capability = (await deps.capabilities()).find((each) => each.kind === "extension" && each.id === hit.dir);
    const config = capability?.kind === "extension" ? capability.config : undefined;
    // a copy whose manifest cannot be read is named by its folder (named), and the note still goes out
    const manifest = await readExtensionManifest(extensionRootOf(extensionDir(deps.root, hit.dir), config?.path)).catch(() => undefined);
    // a source no repo here can be asked about is a source this workspace has no checkout of, which the note says
    const source = config === undefined ? undefined : await checkoutOf(deps.root, config.url).catch(() => undefined);
    return {
        ...named(manifest, hit.dir),
        url: config?.url,
        ref: config?.ref,
        source: source === undefined ? undefined : extensionRootOf(source, config?.path),
    };
};

// Same signature as every edit reviewer: undefined means nothing to say. Once per copy per turn: the model keeps the
// first note in context, and repeating it on every save would bury the edits' own diagnostics.
export const installedCopyReviewer = (deps: InstalledCopyDeps) => {
    const said = new Set<string>();
    return async (file: string, how: string): Promise<string | undefined> => {
        const bakedRoot = deps.bakedRoot();
        const hit = installedCopyOf(file, bakedRoot);
        if (hit === undefined) {
            return undefined;
        }
        const key = hit.kind === "installed" ? `installed:${hit.dir}` : `baked:${hit.name}`;
        if (said.has(key)) {
            return undefined;
        }
        said.add(key);
        const fallback = hit.kind === "installed" ? hit.dir : hit.name;
        const facts = await factsOf(deps, hit).catch((): CopyFacts => ({ id: fallback, short: fallback.replace(/^intentic-/, "") }));
        return installedCopyNote(deps.relative(file) ?? file, how, hit, facts, bakedRoot);
    };
};

// Whether a status read of the install may be kept on the checkout feed. netd's walk leaves out every directory git
// ignores, so a tracked file under one (an install that commits a `dist/` its .gitignore names) changes unseen, and a
// rebuild there would be answered from a stale reading. Asked once per generation, and only where it is no: a
// .gitignore edit moves the count and netd walks again from the root, so the answer holds as long as the count does.
const feedSeesAll = (dir: string): Promise<boolean> =>
    readOnFeed(
        "tracked-ignored",
        dir,
        defaultGit,
        async () => (await defaultGit(dir, ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"])).stdout === "",
    );

// The install's dirty paths: on the feed where it sees every file a status reads, from git directly where it does not.
// 2026-11-24 audit: read uncached after every shell command of every turn, these were 40% of the daemon's git.
const installStatusPaths = async (dir: string): Promise<string[]> => statusPaths(dir, (await feedSeesAll(dir)) ? defaultGit : uncachedGit);

// The same runner under another name, so readOnFeed never keeps what it reads.
const uncachedGit: GitRunner = (dir, args, env) => defaultGit(dir, args, env);

// Every dirty file in the installs' checkouts, workspace-relative (.intentic/local/extensions/<id>/<path>), for the
// shell edit tracker: a build or a `sed -i` inside an install shows up as a change the command made, so the note above
// answers it too. Installs are git clones, so their own status is the honest reading.
// With `since`, an install whose checkout feed reports no writes since `since` is skipped with zero git spawns —
// matching checkoutDirtyPaths so read-only Bash commands never scan installed extensions.
export const installedCopyDirtyPaths =
    (root: string) =>
    async (since?: number): Promise<string[]> => {
        const base = extensionsRoot(root);
        // No installs folder is no install; any other refusal reaches the caller.
        const dirs = await readdir(base, { withFileTypes: true }).catch((error: unknown) => {
            if (isMissing(error)) {
                return [];
            }
            throw error;
        });
        const listed = await Promise.all(
            dirs
                .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
                .map(async (entry) => {
                    const dir = join(base, entry.name);
                    if (since !== undefined && (await stoodStillSince(dir, since))) {
                        return [];
                    }
                    return (await installStatusPaths(dir).catch((): string[] => [])).map(
                        (path) => `.intentic/local/extensions/${entry.name}/${path}`,
                    );
                }),
        );
        return listed.flat();
    };
