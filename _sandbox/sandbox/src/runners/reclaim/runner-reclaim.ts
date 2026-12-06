import { access, lstat, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { RunnerHeldTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Logger } from "pino";
import { type Chore, HOUR_MS } from "../../system/chore-clock.js";
import { readRunningPrograms, type RunningProgram } from "../../system/resources/storage/running-programs.js";
import type { TreePool, TreeState } from "../offload/offload-trees.js";
import { workHandedBack } from "../runner-sync.js";

/* A RUNNER GIVES ITS DISK BACK WHEN ITS PARENT STOPS USING IT (2026-12-06). A runner holds nothing that must persist:
   it exists to take its parent's offloaded lines and delegated conversations, and everything it keeps for them is a
   cache the next one makes again. Nothing ever removed any of it, so on omen that day the intentic runner's history
   volume held 77 GB (offload trees 35, sixteen finished `sub-*` checkouts of 4 to 7.5 GB each 30, sccache 4.4), its
   engine 53 GB more, and shinobi-society's runner 41.5 GB (trees 21.3, sccache 12) with 11.6 GB in its workspace's
   records, all on one Windows drive that had run out.

   So once the parent has sent nothing for the idle window (settings `runnerReclaimHours`, a day by default, pushed from
   the parent with its other settings): no offloaded line, no turn, no move of any conversation here, the runner
   takes back, each by the mechanism that owns it:
   - offload trees (offload/offload-trees.ts): all but the one each repo used last; after LONG_IDLE_WINDOWS windows, all
   - checkouts of conversations settled that long whose work the parent already holds (runner-sync.ts workHandedBack),
     retired as a held checkout is (conversations/registry/archive.ts): the work stays on its branch, the next turn
     brings the copy back
   - the compiler cache (the rust-cache pack's sccache) down to SCCACHE_IDLE_CAP_BYTES, its least recently used first,
     and all of it after LONG_IDLE_WINDOWS windows; only while no sccache server runs
   - the files its turns left (artifacts, browser captures), which went home to the parent as each turn ended
     (held-turns/runner-artifacts.ts), and its Claude sessions compressed rather than plain
   - what its Docker engine no longer uses, where it runs one (capabilities/handlers/docker-prune.ts)
   Never a tree a line holds, a conversation with a turn or anything else under way, or anything used within the window;
   and only on a runner, never on the parent sandbox. */

// Past this many idle windows the runner keeps no offload tree and no compiler cache at all.
const LONG_IDLE_WINDOWS = 3;

// What the compiler cache keeps once the runner is idle: its most recently used crates, a few builds' worth.
export const SCCACHE_IDLE_CAP_BYTES = 2 * 1024 ** 3;

// How the runner stands: work running now, used within the window, idle past it, or idle past LONG_IDLE_WINDOWS of them.
export type ReclaimStage = "working" | "recent" | "idle" | "long";

/** Where the runner stands, from whether anything runs and when its parent last used it; a window of 0 never reclaims. */
export const reclaimStage = (input: { readonly working: boolean; readonly lastUsedAt: number; readonly now: number; readonly idleMs: number }): ReclaimStage => {
    if (input.working) {
        return "working";
    }
    const idle = input.now - input.lastUsedAt;
    if (input.idleMs <= 0 || idle < input.idleMs) {
        return "recent";
    }
    return idle >= input.idleMs * LONG_IDLE_WINDOWS ? "long" : "idle";
};

const reclaiming = (stage: ReclaimStage): boolean => stage === "idle" || stage === "long";

// A busy tree counts as used now.
const usedAt = (tree: TreeState, now: number): number => (tree.busy ? now : tree.lastUsedAt);

/**
 * The trees an idle runner drops: every one but the most recently used of each repo, and on a long idle that one too.
 * A tree a line holds, or one used within the window, always stays.
 */
export const treesToDrop = (trees: readonly TreeState[], stage: ReclaimStage, now: number, idleMs: number): TreeState[] => {
    if (!reclaiming(stage)) {
        return [];
    }
    const warmest = new Map<string, TreeState>();
    for (const tree of trees) {
        const best = warmest.get(tree.repo);
        if (best === undefined || usedAt(tree, now) > usedAt(best, now) || (usedAt(tree, now) === usedAt(best, now) && tree.tree < best.tree)) {
            warmest.set(tree.repo, tree);
        }
    }
    return trees.filter((tree) => !tree.busy && now - tree.lastUsedAt >= idleMs && (stage === "long" || warmest.get(tree.repo) !== tree));
};

// One file of the compiler cache.
export interface CacheFile {
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
}

/**
 * The cache files to remove to bring the cache under `capBytes`, least recently used first (sccache stamps a file it
 * reads, so its mtime is its last use). One used within `keepRecentMs` stays whatever the cap, and counts toward it.
 */
export const cacheFilesToTrim = (files: readonly CacheFile[], capBytes: number, now: number, keepRecentMs: number): CacheFile[] => {
    let kept = 0;
    const trimmed: CacheFile[] = [];
    for (const file of files.toSorted((left, right) => right.mtimeMs - left.mtimeMs)) {
        if (now - file.mtimeMs < keepRecentMs || kept + file.size <= capBytes) {
            kept += file.size;
        } else {
            trimmed.push(file);
        }
    }
    return trimmed;
};

// The cache's capacity at each stage: a few builds' worth on an idle runner, nothing on a long idle one.
export const cacheCapOf = (stage: ReclaimStage): number | undefined => {
    if (stage === "long") {
        return 0;
    }
    return stage === "idle" ? SCCACHE_IDLE_CAP_BYTES : undefined;
};

// Every regular file under the cache folder.
const cacheFiles = async (dir: string): Promise<CacheFile[]> => {
    // allow(silent-catch): a runner that never compiled Rust has no cache folder, which holds nothing to trim
    const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
    const files: CacheFile[] = [];
    for (const entry of entries) {
        if (!entry.isFile()) {
            continue;
        }
        const path = join(entry.parentPath, entry.name);
        // allow(silent-catch): a file gone since the listing is nothing to trim
        const seen = await lstat(path).catch(() => undefined);
        if (seen !== undefined) {
            files.push({ path, size: seen.size, mtimeMs: seen.mtimeMs });
        }
    }
    return files;
};

// An sccache server holds its index of the cache in memory; nothing is removed under one.
const sccacheRunning = (programs: readonly RunningProgram[]): boolean => programs.some((program) => basename(program.argv[0] ?? "") === "sccache");

/** Trims the compiler cache to the stage's cap; answers the bytes it removed. */
export const trimCompilerCache = async (dir: string, stage: ReclaimStage, now: number, idleMs: number, programs: readonly RunningProgram[]): Promise<number> => {
    const cap = cacheCapOf(stage);
    if (cap === undefined || sccacheRunning(programs)) {
        return 0;
    }
    let freed = 0;
    for (const file of cacheFilesToTrim(await cacheFiles(dir), cap, now, idleMs)) {
        await rm(file.path, { force: true });
        freed += file.size;
    }
    return freed;
};

/** What decides whether the parent holds everything a conversation's checkouts here hold. */
export interface HandedBackDeps {
    readonly held: (conversationId: string) => RunnerHeldTurn;
    readonly worktreeDir: (conversationId: string, repo: string) => string;
}

/**
 * Whether the parent already has all of a conversation's work here: no turn held for it that the parent has not
 * collected (a `finished` one is exactly that), and every checkout of it clean and inside what the parent last had.
 */
export const handedBack = async (deps: HandedBackDeps, conversationId: string, repos: readonly { readonly repo: string }[]): Promise<boolean> => {
    if (deps.held(conversationId).state !== "none") {
        return false;
    }
    for (const { repo } of repos) {
        const checkout = deps.worktreeDir(conversationId, repo);
        // allow(silent-catch): a checkout that is not there holds nothing the parent lacks
        const present = await access(checkout).then(() => true, () => false);
        if (present && !(await workHandedBack(checkout, conversationId))) {
            return false;
        }
    }
    return true;
};

export interface RunnerReclaimDeps {
    // Whether this daemon is a runner (runner-mode.ts): on any other sandbox the reclaim never runs.
    readonly isRunner: () => boolean;
    // A turn runs here now.
    readonly working: () => boolean;
    // When the parent last moved any conversation here: its latest card's `updatedAt`; 0 for none.
    readonly lastConversationAt: () => number;
    // The idle window in hours (settings `runnerReclaimHours`); 0 never reclaims.
    readonly idleHours: () => Promise<number>;
    readonly trees: Pick<TreePool, "trees" | "drop">;
    readonly sccacheDir: string;
    readonly programs?: () => Promise<readonly RunningProgram[]>;
    // Retires the checkouts of conversations settled `quietMs` whose work the parent holds; answers their ids.
    readonly checkouts: (now: number, quietMs: number) => Promise<readonly string[]>;
    // Removes the files turns left that sat untouched `keepMs`; answers how many items went.
    readonly leftovers: (keepMs: number) => Promise<number>;
    // Compresses the Claude sessions untouched `coldMs`.
    readonly sessions: (coldMs: number) => Promise<void>;
    // Prunes the engine's unused images, volumes and caches; false where no engine runs to prune.
    readonly docker: () => Promise<boolean>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
}

// The quiet spell (by when the parent last used the runner) the engine was last pruned in.
export interface PruneMemo {
    at?: number;
}

// What one pass did, for its log line and for tests.
export interface ReclaimPass {
    readonly stage: ReclaimStage;
    readonly trees: readonly string[];
    readonly checkouts: readonly string[];
    readonly cacheBytes: number;
    readonly leftovers: number;
}

// Runs one step, logging a failure so the steps after it still run; answers `fallback` for a failed one.
const step = async <T>(deps: RunnerReclaimDeps, what: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        deps.logger.warn({ err: error, what }, "runner reclaim: a step failed, the next pass tries again");
        return fallback;
    }
};

// Drops the trees the stage lets go, each only if no line took it meanwhile; answers the ones that went.
const dropTrees = async (deps: RunnerReclaimDeps, trees: readonly TreeState[], stage: ReclaimStage, now: number, idleMs: number): Promise<string[]> => {
    const dropped: string[] = [];
    for (const tree of treesToDrop(trees, stage, now, idleMs)) {
        if (await deps.trees.drop(tree.tree)) {
            dropped.push(tree.tree);
        }
    }
    return dropped;
};

/**
 * One pass: where the runner stands, then every rule its stage allows. `pruned` remembers the quiet spell the engine was
 * last pruned in, so an idle runner prunes it once per spell rather than every hour.
 */
export const reclaimRunner = async (deps: RunnerReclaimDeps, pruned: PruneMemo = {}): Promise<ReclaimPass> => {
    const now = (deps.now ?? Date.now)();
    if (!deps.isRunner()) {
        return { stage: "recent", trees: [], checkouts: [], cacheBytes: 0, leftovers: 0 };
    }
    const idleMs = (await deps.idleHours()) * HOUR_MS;
    const trees = await deps.trees.trees();
    const lastUsedAt = Math.max(deps.lastConversationAt(), ...trees.map((tree) => usedAt(tree, now)));
    const stage = reclaimStage({ working: deps.working() || trees.some((tree) => tree.busy), lastUsedAt, now, idleMs });
    if (!reclaiming(stage)) {
        return { stage, trees: [], checkouts: [], cacheBytes: 0, leftovers: 0 };
    }
    const programs = await (deps.programs ?? readRunningPrograms)();
    const pass: ReclaimPass = {
        stage,
        trees: await step(deps, "offload trees", () => dropTrees(deps, trees, stage, now, idleMs), []),
        checkouts: await step(deps, "checkouts", () => deps.checkouts(now, idleMs), []),
        cacheBytes: await step(deps, "compiler cache", () => trimCompilerCache(deps.sccacheDir, stage, now, idleMs, programs), 0),
        leftovers: await step(deps, "leftover files", () => deps.leftovers(idleMs), 0),
    };
    await step(deps, "sessions", () => deps.sessions(idleMs), undefined);
    if (pruned.at !== lastUsedAt && (await step(deps, "docker", deps.docker, true))) {
        pruned.at = lastUsedAt;
    }
    if (pass.trees.length > 0 || pass.checkouts.length > 0 || pass.cacheBytes > 0 || pass.leftovers > 0) {
        deps.logger.info(
            {
                stage,
                idleHours: Math.round((now - lastUsedAt) / HOUR_MS),
                trees: pass.trees.map((tree) => basename(tree)),
                checkouts: pass.checkouts,
                cacheMb: Math.round(pass.cacheBytes / 1024 ** 2),
                leftovers: pass.leftovers,
            },
            "runner reclaim: gave back what an idle runner does not need",
        );
    }
    return pass;
};

// Hourly, on a runner only, while no turn runs there.
export const runnerReclaimChore = (deps: RunnerReclaimDeps): Chore => {
    const pruned: PruneMemo = {};
    return {
        name: "runner-reclaim",
        everyMs: HOUR_MS,
        when: () => deps.isRunner() && !deps.working(),
        run: async () => void (await reclaimRunner(deps, pruned)),
    };
};
