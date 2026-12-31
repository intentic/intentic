import { sharedTitleOf } from "../seal/seal-family.js";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { OriginAgent } from "@intentic/sandbox-contract/schemas/git/git";
import type { Logger } from "pino";
import { headSha } from "../../git/changes/changes.js";
import { mergeBaseOf } from "../../git/feed/ancestry.js";
import { mainLineUnder } from "./agent-changes.js";
import { materializedPaths } from "../../git/changes/changes-porcelain.js";
import { opt } from "../../opt.js";
import type { AgentsRegistry } from "../registry/agents-registry.js";
import { type PersistedAgent, reposOf, worktreeOf } from "../registry/agents-store.js";
import { branchOf } from "./branch/branch-repos.js";
import { createPathLists, type ExpiryTracker } from "../registry/expiry.js";
import { derivedChanges, landedFilesIn } from "./rederive.js";

// Per-file attribution for the Changes panel, derived from git, never recorded separately: land patches landedTip's
// range in and records the tip (land.ts), so the claim is the diff back to the merge-base, not the frozen creation base
// a rebase would inflate. A path expires from the claim once the user commits it. A file the repository derives is no
// branch's: no land carries it, the land writes it again in the tree (rederive.ts), and while it differs from HEAD it is
// the newest landing's, so it rides the next commit of landed work, whose sources it was derived from.

// When this conversation's work last reached a main checkout; undefined for one that never landed.
const lastLandedAt = (entry: PersistedAgent): number | undefined => {
    const times = reposOf(entry).flatMap((composed) => composed.landedAt ?? []);
    return times.length === 0 ? undefined : Math.max(...times);
};

// One landing identified by what it did, not who did it: the same agent landing twice makes two claims, both measured.
const landingKey = (repo: string, head: string, tip: string): string => `${repo} ${head} ${tip}`;

// One live landing of one agent into one repo, as the registry recorded it.
interface Landing {
    readonly id: string;
    readonly base: string;
    readonly tip: string;
    readonly head: string;
    // Where its files are counted from, when not from where the branch left the main line (RepoRecord.landedFrom).
    readonly from: string | undefined;
    readonly at: number;
}

// Every derived path that differs from HEAD, as the newest landing's (the claim this file's head describes).
const claimDerived = async (dir: string, landings: readonly Landing[], origins: Record<string, string[]>, git: GitRunner): Promise<void> => {
    const [newest] = landings;
    if (newest === undefined) {
        return;
    }
    for (const path of await derivedChanges(dir, git)) {
        origins[path] = [newest.id];
    }
};

/** The paths `id` still claims, out of what `forRepo` answered: what a commit of its landed work carries. */
export const claimedPaths = (origins: Readonly<Record<string, readonly string[]>>, id: string): string[] =>
    Object.keys(origins).filter((path) => origins[path]?.includes(id) === true);

export interface AgentOrigins {
    // path -> ids that landed it, newest first; empty when nothing here is attributable.
    readonly forRepo: (repo: string, dir: string, head?: string, view?: GitView) => Promise<Readonly<Record<string, readonly string[]>>>;
    // Resolved here, not the client: attribution reads the whole registry, archived agents included.
    readonly identify: (ids: Iterable<string>) => Record<string, OriginAgent>;
    // Cache sizes and text weight for the durable resource series; these maps were once a memory leak.
    readonly metrics: () => Readonly<Record<string, number>>;
}

export const createAgentOrigins = (
    options: { readonly agents: AgentsRegistry; readonly logger: Logger; readonly expiry: ExpiryTracker },
    git: GitRunner = defaultGit,
): AgentOrigins => {
    const { agents, logger, expiry } = options;
    // Every span here is between two fixed shas, so one diff each is all it costs; dropped once absorbed.
    const cache = createPathLists();
    const anchors = new Map<string, string>();
    // Unresolvable shas are remembered, so a broken landing fails once, not every scan; a restart retries.
    const unresolvable = new Set<string>();
    // Source claims are between fixed shas. Derived paths are read separately on EVERY ask: their background writer
    // moves neither HEAD nor the landings, so caching them here hid outputs written after the first Changes scan.
    const answers = new Map<string, { readonly key: string; readonly origins: Record<string, string[]> }>();

    // Every path a span touches, including both legs of a rename (`--no-renames`, since git defaults renames on):
    // `--name-only` alone reports a rename only at its destination, hiding the deletion from the panel entirely.
    const pathsBetween = async (dir: string, repo: string, key: string, args: readonly string[]): Promise<readonly string[]> => {
        const hit = cache.get(key);
        if (hit !== undefined) {
            return hit;
        }
        // Copied out of stdout, never sliced: a sliced path would pin the whole parent listing here.
        const paths = materializedPaths((await git(dir, ["diff", "--name-only", "--no-renames", "-z", ...args, ...landedFilesIn(repo)])).stdout);
        cache.set(key, paths);
        return paths;
    };

    // What the agent wrote, read as it wrote it (anchor..tip).
    const landedPaths = (dir: string, repo: string, anchor: string, tip: string): Promise<readonly string[]> =>
        pathsBetween(dir, repo, `landed ${repo} ${anchor} ${tip}`, [anchor, tip]);

    // What the land actually put in the tree (landedHead..tip); both ends fixed, so read once per landing, ever.
    const appliedPaths = (dir: string, repo: string, landedHead: string, tip: string): Promise<readonly string[]> =>
        pathsBetween(dir, repo, `applied ${repo} ${landedHead} ${tip}`, [landedHead, tip]);

    // Where the branch left the main line (mainLineUnder), so the claim is the agent's own work, not what a rebase pulled
    // in nor what a rewritten main dropped under it; falls back to the recorded base for unrelated histories. Keyed on tip alone: a rebase already mints a new tip.
    const checkpointOf = async (dir: string, repo: string, head: string, tip: string, base: string): Promise<string> => {
        const key = `anchor ${repo} ${tip}`;
        const hit = anchors.get(key);
        if (hit !== undefined) {
            return hit;
        }
        const merged = await mergeBaseOf(dir, head, tip, git);
        // A main rewritten behind the landing's base must not hand its dropped commits to the landing; for unrelated
        // histories the recorded base is all there is.
        const anchor = merged === undefined ? base : await mainLineUnder(dir, merged, base, tip, git);
        anchors.set(key, anchor);
        return anchor;
    };

    // An absorbed landing is never read again, so its cached spans are dead weight, dropped the moment the mark lands.
    const dropSpans = (repo: string, landedHead: string, tip: string, anchor: string): void => {
        cache.delete(`landed ${repo} ${anchor} ${tip}`);
        cache.delete(`applied ${repo} ${landedHead} ${tip}`);
        expiry.drop(repo, landedHead);
        anchors.delete(`anchor ${repo} ${tip}`);
    };

    // One entry per agent landed into this repo, newest first, the order the panel shows chips in.
    const liveLandings = (repo: string, view?: GitView): Landing[] =>
        agents
            .ids()
            .flatMap((id) => {
                const entry = agents.entry(id);
                // A child whose last land went into its parent's checkout put nothing in the main tree: its work
                // reaches it with the parent's own land, and is the parent's claim there. Nor did a repo started from a branch.
                if (entry === undefined || (entry.placement.kind === "worktree" && entry.placement.landedInto !== view?.agent)) {
                    return [];
                }
                const composed = reposOf(entry).find((candidate) => candidate.repo === repo);
                if (composed?.landedTip === undefined || composed.landedHead === undefined || branchOf(worktreeOf(entry), repo) !== view?.branch) {
                    return [];
                }
                // Absorbed or unresolvable landings skip all git; a fresh land gets a new, unmarked row.
                if (composed.absorbed !== undefined || unresolvable.has(landingKey(repo, composed.landedHead, composed.landedTip))) {
                    return [];
                }
                return [{ id, base: composed.base, tip: composed.landedTip, head: composed.landedHead, from: composed.landedFrom, at: composed.landedAt ?? 0 }];
            })
            .toSorted((a, b) => b.at - a.at);

    // Adds one landing's still-claimed paths to `origins`: its own paths narrowed to what the land put in the tree,
    // minus what history has since absorbed. A landing with nothing left is marked absorbed so no scan re-derives it.
    const claim = async (repo: string, dir: string, head: string, landing: Landing, origins: Record<string, string[]>): Promise<void> => {
        try {
            const applied = new Set(await appliedPaths(dir, repo, landing.head, landing.tip));
            const retired = await expiry.committedSince(dir, repo, landing.head, head, applied);
            const anchor = landing.from ?? (await checkpointOf(dir, repo, head, landing.tip, landing.base));
            let total = 0;
            let claimed = 0;
            for (const path of await landedPaths(dir, repo, anchor, landing.tip)) {
                if (!applied.has(path)) {
                    continue;
                }
                total += 1;
                if (retired.has(path)) {
                    continue;
                }
                claimed += 1;
                (origins[path] ??= []).push(landing.id);
            }
            // Nothing left to claim: recorded on the entry so no scan re-derives it; cached spans drop too.
            if (claimed === 0) {
                dropSpans(repo, landing.head, landing.tip, anchor);
                void agents
                    .markLandingAbsorbed(landing.id, repo, landing.head, landing.tip, total)
                    .catch((error: unknown) => logger.debug({ err: error, repo, agent: landing.id }, "agent origins: absorbed mark not persisted"));
            }
        } catch (error) {
            // Unresolvable shas leave the agent unattributed; remembered so the next scan skips it outright.
            unresolvable.add(landingKey(repo, landing.head, landing.tip));
            logger.debug({ err: error, repo, agent: landing.id }, "agent origins: delta unresolvable");
        }
    };

    return {
        metrics: () => ({
            spans: cache.size(),
            anchors: anchors.size,
            unresolvable: unresolvable.size,
            pathCharacters: cache.weight(),
        }),
        // Straight off persisted entries (finds archived agents too); an id with no entry left is simply omitted.
        identify: (ids) => {
            const identities: Record<string, OriginAgent> = {};
            for (const id of ids) {
                const entry = agents.entry(id);
                if (entry === undefined) {
                    continue;
                }
                identities[id] = {
                    provider: entry.profile.provider,
                    ...opt("title", sharedTitleOf(entry)),
                    // Written at land time from the diff, describing the change, not the ask the title names.
                    ...opt("landedMessage", entry.landing.message),
                    ...opt("landedAt", lastLandedAt(entry)),
                };
            }
            return identities;
        },
        forRepo: async (repo, dir, knownHead, view) => {
            const landings = liveLandings(repo, view);
            if (landings.length === 0) {
                return {};
            }
            const head = knownHead ?? (await headSha(dir, git));
            if (head === undefined) {
                return {};
            }
            // With where each is counted from: an Undo moves that alone (undo/undo.ts), and the claim with it.
            const key = [head, ...landings.map((landing) => `${landing.id} ${landing.head} ${landing.tip} ${landing.from ?? ""}`)].join("\0");
            const answered = answers.get(dir);
            const sources = answered?.key === key ? answered.origins : {};
            if (answered?.key !== key) {
                for (const landing of landings) {
                    await claim(repo, dir, head, landing, sources);
                }
                answers.set(dir, { key, origins: sources });
            }
            const origins = { ...sources };
            await claimDerived(dir, landings, origins, git);
            return origins;
        },
    };
};
