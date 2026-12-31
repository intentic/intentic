import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { keyedLock, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Logger } from "pino";
import { z } from "zod";
import { materializedPaths } from "../../git/changes/changes-porcelain.js";
import { runCheck } from "../../workload/run-check.js";
import type { ActivityStore } from "../../activity/activity-store.js";
import { ROOT_REPO } from "../../workspace/layout/repo-discovery.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import type { LandOutcome } from "./land.js";
import { unhiddenSentences } from "./unhidden/unhidden.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";

// Exclude merge=derived files from land/rebase deltas; regenerate them from landed sources in the destination tree with its dependencies.
// After the land lease releases, run only derived writers, serializing per tree and coalescing bursts of lands: the writers
// of tracked files under the repo lock, which every Commit and version commit waits for, since it carries what they
// write; then the writers of ignored files (main's dist) with the lock released, which nothing waits for. Until
// 2026-12 both ran under the lock, and of 38 slow Stage presses on intentic in a week, 36 had waited on it (7 s mean,
// 40 s worst). Since 2026-12-22 a chip or a file staged meanwhile waits for neither: it goes ahead beside the writers
// (store/git/repo-lock.ts), and what they move under it is staged again before any commit is let through
// (`afterDeriving`). Keep rustfmt and ratchet tightening out of land. Writer failures leave existing files for CI to
// report rather than failing the land.

export const REPO_FIXERS = "_tools/scripts/verify/fixers.mjs";

// The pathspec that ends every delta a land reads: the whole tree but what the repository marks derived.
export const UNDERIVED: readonly string[] = ["--", ":/", ":(exclude,attr:merge=derived)"];
// The same for a reading of which files a land put in `repo`'s tree. Root's submodules are nested repositories, each with
// a land of its own, and `git apply` writes no pointer to one, so a pointer the branch moved is no file the land wrote.
export const landedFilesIn = (repo: string): readonly string[] => (repo === ROOT_REPO ? ["--ignore-submodules=all", ...UNDERIVED] : UNDERIVED);
// The same mark asked the other way: only what the repository derives.
const DERIVED: readonly string[] = ["--", ":(attr:merge=derived)"];

// The derived writers (the contract built from source, every stored shape frozen) run in seconds; past three minutes, stuck.
const FIXERS_TIMEOUT_MS = 180_000;

// The one line fixers.mjs prints: the fixers that ran and the repo-relative paths whose content they moved.
const FixersOutputSchema = z.object({ ran: z.array(z.string()), wrote: z.array(z.string()) });
const NOTHING_RAN = JSON.stringify({ ran: [], wrote: [] });

// Which half of the derived writers a run is (fixers.mjs `--only derived:<half>`): `tracked` writes what a commit of the
// landed work carries, so it runs under the repo lock; `untracked` writes only what git ignores, so it runs without it.
export type FixersPass = "tracked" | "untracked";

// fixers.mjs exits 2 only on an argument it refuses, and every argument here but the half is one it has always taken: a
// 2 answering a half is a fixers.mjs from before the halves.
const REFUSED_ARGUMENT = 2;

// What one repository's derived writers did in the tree a land wrote into; `failed` when they could not run at all.
export type Rederived =
    | { readonly repo: string; readonly ran: readonly string[]; readonly wrote: readonly string[] }
    | { readonly repo: string; readonly failed: string };

// One repo a land wrote into the main tree: the checkout, and the delta as the branch made it, derived paths included,
// since a writer is chosen by its inputs.
export interface RederiveWrite {
    readonly repo: string;
    readonly main: string;
    readonly from: string;
    readonly tip: string;
}

// What the derived writers are handed for a land into the main tree: each patch it wrote, never a three-way write, which
// left markers for a person, and none for a repository that ships no fixers. Undefined when there is none. A child's land
// into its parent's checkout hands nothing: the parent's own land reaches the main tree with the child's work in its delta.
export const rederiveWrites = async (writes: readonly ((RederiveWrite & { readonly kind: string }) | undefined)[]): Promise<RederiveWrite[] | undefined> => {
    const patches = writes.flatMap((write) =>
        write === undefined || write.kind === "merge" ? [] : [{ repo: write.repo, main: write.main, from: write.from, tip: write.tip }],
    );
    // Looked at here, inside the land: scheduling them must not wait, or a Commit right behind the land would find
    // nothing owed yet.
    const ships = await Promise.all(patches.map(({ main }) => pathExists(join(main, REPO_FIXERS))));
    const handed = patches.filter((_, index) => ships[index] === true);
    return handed.length > 0 ? handed : undefined;
};

// Runs one half of the repository's derived writers in `dir` over the paths listed in `pathsFile`, answering what they printed.
export type FixersRunner = (dir: string, pathsFile: string, pass: FixersPass) => Promise<string>;

// Both halves run beside an index a person is staging or committing: their `git status` reads must not take the lock
// that write needs. The tracked half is what a Commit waits for, so it runs as the daemon's own services do; at a build's
// niceness (19, idle disk) it took a median of 8 s of the lands it was slow for, on a machine busy with builds. The dist
// is one of those builds.
const runFixers = (dir: string, pathsFile: string, only: string, pass: FixersPass) =>
    runCheck({
        argv: [process.execPath, REPO_FIXERS, "--worktree", dir, "--paths-file", pathsFile, "--only", only],
        cwd: dir,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
        timeoutMs: FIXERS_TIMEOUT_MS,
        workload: { class: pass === "tracked" ? "service" : "toolchain" },
        kind: "fixers",
        captureBytes: 64 * 1024,
        keep: "tail",
    });

const defaultRunner: FixersRunner = async (dir, pathsFile, pass) => {
    let ran = await runFixers(dir, pathsFile, `derived:${pass}`, pass);
    // A checkout whose fixers.mjs predates the halves: the tracked run is every writer under the lock, as it always was,
    // and leaves the untracked run nothing to do.
    if (ran.exitCode === REFUSED_ARGUMENT) {
        if (pass === "untracked") {
            return NOTHING_RAN;
        }
        ran = await runFixers(dir, pathsFile, "derived", pass);
    }
    if (ran.exitCode !== 0) {
        throw new Error(ran.spawnError ?? ran.ended ?? (ran.stderr.trim() || `exit ${String(ran.exitCode)}`));
    }
    return ran.stdout;
};

// Runs one half of the derived writers in `main` over `paths`. Undefined where the repository ships no fixers; never throws.
const rederive = async (main: string, repo: string, paths: readonly string[], run: FixersRunner, pass: FixersPass): Promise<Rederived | undefined> => {
    if (!(await pathExists(join(main, REPO_FIXERS)))) {
        return undefined;
    }
    const scratch = await mkdtemp(join(tmpdir(), "intentic-rederive-"));
    try {
        const pathsFile = join(scratch, "paths");
        await writeFile(pathsFile, paths.join("\n"));
        const printed = FixersOutputSchema.parse(JSON.parse((await run(main, pathsFile, pass)).trim().split("\n").at(-1) ?? ""));
        return { repo, ...printed };
    } catch (error) {
        return { repo, failed: errorMessage(error) };
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

export interface RederiveDeps {
    readonly agentWorktrees: Pick<AgentWorktrees, "withRepoLock">;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Where afterLand tells the owner what it did with files an ignore-rule change put on show; a door without one logs it.
    readonly activity?: Pick<ActivityStore, "append">;
}

// Per main checkout: the paths lands wrote that no tracked run has taken yet, the run draining them while one is going,
// what the hand-offs waiting on the next tracked run wait for, and every hand-off not yet through one (what
// rederiveSettled waits on); then the paths the untracked run still owes a look at, and that run while one is going.
interface TreeQueue {
    readonly repo: string;
    readonly pending: Set<string>;
    readonly ids: Set<string>;
    readonly handed: Set<Promise<void>>;
    // What was staged while the writers ran and takes what they move, by who staged it (afterDeriving).
    readonly follow: Map<string, (wrote: readonly string[]) => Promise<void>>;
    draining: Promise<void> | undefined;
    taken: PromiseWithResolvers<void>;
    readonly owed: Set<string>;
    readonly owedIds: Set<string>;
    building: Promise<void> | undefined;
}
const queues = new Map<string, TreeQueue>();

/** Main-tree repositories whose tracked hand-offs a Commit would wait for right now. */
export const derivingRepos = (root: string): string[] => [...queues].flatMap(([main, { repo, handed }]) =>
    handed.size > 0 && main === (repo === "root" ? root : join(root, repo)) ? [repo] : [],
);

const queueOf = (main: string, repo: string): TreeQueue => {
    const known = queues.get(main);
    if (known !== undefined) {
        return known;
    }
    const queue: TreeQueue = {
        repo,
        pending: new Set(),
        ids: new Set(),
        handed: new Set(),
        follow: new Map(),
        draining: undefined,
        taken: Promise.withResolvers(),
        owed: new Set(),
        owedIds: new Set(),
        building: undefined,
    };
    queues.set(main, queue);
    return queue;
};

const report = (logger: RederiveDeps["logger"], ids: readonly string[], done: Rederived): void => {
    if ("failed" in done) {
        logger.warn({ ids, repo: done.repo, reason: done.failed }, "land: the repository's fixers could not run where the work landed");
    } else if (done.wrote.length > 0) {
        logger.info({ ids, ...done }, "land: the repository's fixers derived files again where the work landed");
    }
};

/**
 * Asks, for something staged in `main` while its derived files are owed, to be told what each tracked run wrote, in
 * time to stage it before a commit goes through: `task` runs under the repo's index lock, once per `key`, after every run
 * until none is owed. Asked BEFORE the staging reads the tree: writers that finish in between are then either told of
 * here or already read there. False, and nothing asked, where no writer is owed.
 */
export const afterDeriving = (main: string, key: string, task: (wrote: readonly string[]) => Promise<void>): boolean => {
    const queue = queues.get(main);
    if (queue === undefined || queue.handed.size === 0) {
        return false;
    }
    queue.follow.set(key, task);
    return true;
};

// Hands what a run wrote to everything staged beside it. Inside that run's hold of the lock: an `index` task never
// waits for a `derive` one (store/git/repo-lock.ts), so this nests where nothing else may.
const tellFollowers = async (deps: RederiveDeps, queue: TreeQueue, wrote: readonly string[]): Promise<void> => {
    if (wrote.length === 0) {
        return;
    }
    for (const [key, task] of queue.follow) {
        try {
            await deps.agentWorktrees.withRepoLock(queue.repo, () => task(wrote), "index");
        } catch (error) {
            deps.logger.warn({ err: error, repo: queue.repo, key }, "land: what the repository's fixers wrote could not be staged beside the work it came from");
        }
    }
};

// One tracked run under the repo lock, so no land writes the tree while the writers read and write it, and no commit
// records the landed work without what they write.
const runLocked = async (deps: RederiveDeps, main: string, queue: TreeQueue, paths: readonly string[], run: FixersRunner): Promise<Rederived | undefined> => {
    try {
        return await deps.agentWorktrees.withRepoLock(
            queue.repo,
            async () => {
                const done = await rederive(main, queue.repo, paths, run, "tracked");
                await tellFollowers(deps, queue, done !== undefined && "wrote" in done ? done.wrote : []);
                return done;
            },
            "derive",
        );
    } catch (error) {
        return { repo: queue.repo, failed: errorMessage(error) };
    }
};

// Takes whatever is pending in one go, so every land that came while a run was going is folded into the next one, and
// lets the hand-offs it took go as soon as that run ends. The draining mark is cleared with no await after the last look
// at `pending`, so a path added later always starts a run; the untracked run is started once no tracked one is left.
const drain = async (deps: RederiveDeps, main: string, queue: TreeQueue, run: FixersRunner): Promise<void> => {
    try {
        while (queue.pending.size > 0) {
            const paths = [...queue.pending].toSorted();
            const ids = [...queue.ids];
            const taken = queue.taken;
            queue.pending.clear();
            queue.ids.clear();
            queue.taken = Promise.withResolvers();
            try {
                const done = await runLocked(deps, main, queue, paths, run);
                if (done !== undefined) {
                    report(deps.logger, ids, done);
                }
            } finally {
                taken.resolve();
            }
            for (const path of paths) {
                queue.owed.add(path);
            }
            for (const id of ids) {
                queue.owedIds.add(id);
            }
        }
    } finally {
        queue.draining = undefined;
    }
    queue.building ??= build(deps, main, queue, run);
};

// THE BUILD AND THE LANDS IT COMPILES. The untracked writers compile the sources they find (main's dist), so a land
// writing a source mid-build would leave a dist stamped after that source yet built from the one before it, which every
// staleness check then reads as current. A land waits out a build of its tree before it writes (landAgent), as it
// waited out the whole run when the build held the repo lock; a Stage or a Commit, which writes no source, does not.
const builds = keyedLock<string>();

/** Runs a land's writes into `mains` once no untracked build is going in any of them, holding the next one off meanwhile. */
export const withoutBuilds = <T>(mains: readonly string[], task: () => Promise<T>): Promise<T> => {
    const ordered = [...new Set(mains)].toSorted();
    const acquire = (index: number): Promise<T> => {
        const main = ordered[index];
        return main === undefined ? task() : builds(main, () => acquire(index + 1));
    };
    return acquire(0);
};

// The untracked writers over every path the tracked runs took since its last run, without the repo lock: a Stage or a
// Commit goes ahead beside it, a land waits for it (withoutBuilds). It gives way to a tracked run (one in hand when it
// looks again stops it, and that run's drain starts it again), so the writers a commit waits for never queue behind a
// build. Never throws.
const build = async (deps: RederiveDeps, main: string, queue: TreeQueue, run: FixersRunner): Promise<void> => {
    try {
        while (queue.owed.size > 0 && queue.draining === undefined) {
            const paths = [...queue.owed].toSorted();
            const ids = [...queue.owedIds];
            queue.owed.clear();
            queue.owedIds.clear();
            const done = await builds(main, () => rederive(main, queue.repo, paths, run, "untracked"));
            if (done !== undefined) {
                report(deps.logger, ids, done);
            }
        }
    } finally {
        queue.building = undefined;
    }
};

// The paths `from`..`tip` changed, read in `main`; none, said, where git could not read them.
const changedPaths = async (deps: RederiveDeps, id: string, write: RederiveWrite, git: GitRunner): Promise<readonly string[]> => {
    try {
        return materializedPaths((await git(write.main, ["diff", "--name-only", "--no-renames", "-z", write.from, write.tip])).stdout);
    } catch (error) {
        deps.logger.warn({ id, repo: write.repo, err: error }, "land: could not read what the work changed, nothing derived again for it");
        return [];
    }
};

// Queues one write's paths and makes sure a run is going; resolves once the tracked run that took them has ended.
const handOver = async (deps: RederiveDeps, id: string, write: RederiveWrite, queue: TreeQueue, git: GitRunner, run: FixersRunner): Promise<void> => {
    const paths = await changedPaths(deps, id, write, git);
    if (paths.length === 0) {
        return;
    }
    for (const path of paths) {
        queue.pending.add(path);
    }
    queue.ids.add(id);
    // Read before a drain starts: a drain swaps it for the next batch's the moment it takes these paths.
    const taken = queue.taken.promise;
    queue.draining ??= drain(deps, write.main, queue, run);
    await taken;
};

/**
 * Hands what land `id` wrote into the main tree to that tree's derived writers, in the background: returns at once, and
 * never throws. A three-way write left markers for a person, so it is not handed here at all (land.ts).
 */
export const scheduleRederive = (
    deps: RederiveDeps,
    id: string,
    writes: readonly RederiveWrite[],
    git: GitRunner = defaultGit,
    run: FixersRunner = defaultRunner,
): void => {
    for (const write of writes) {
        const queue = queueOf(write.main, write.repo);
        const handed = handOver(deps, id, write, queue, git, run);
        queue.handed.add(handed);
        if (queue.handed.size === 1) {
            publishRuntimeChange("landings");
        }
        void handed.finally(() => {
            queue.handed.delete(handed);
            if (queue.handed.size === 0) {
                queue.follow.clear();
                publishRuntimeChange("landings");
            }
        });
    }
};

/**
 * Resolves once no writer of tracked derived files is running or queued for any of `mains`, or after `capMs`; never
 * rejects. What a version commit and a person's Commit wait on, so the derived files ride the commit of the work they
 * were derived from. The untracked writers (the dist) may still be running: a commit carries nothing of theirs.
 */
export const rederiveSettled = async (mains: readonly string[], capMs: number = FIXERS_TIMEOUT_MS): Promise<void> => {
    const going = mains.flatMap((main) => [...(queues.get(main)?.handed ?? [])]);
    if (going.length === 0) {
        return;
    }
    const cap = new AbortController();
    await Promise.race([Promise.allSettled(going), sleep(capMs, { signal: cap.signal, unref: true })]);
    cap.abort();
};

// Commit (or stage a whole scope) only after the background writers, without holding the lock those writers need. A land may queue a
// writer while this caller waits for the lock: check again inside it, release it, and wait for that hand-off too.
export const withRederivedRepo = async <T>(
    main: string,
    locked: <R>(run: () => Promise<R>) => Promise<R>,
    run: () => Promise<T>,
): Promise<T> => {
    for (;;) {
        await rederiveSettled([main]);
        const result = await locked(async () => {
            if ((queues.get(main)?.handed.size ?? 0) > 0) {
                return { ready: false } as const;
            }
            return { ready: true, value: await run() } as const;
        });
        if (result.ready) {
            return result.value;
        }
    }
};

/**
 * The derived paths `dir`'s working tree holds differently from its HEAD: what the next commit of landed work there
 * carries. That includes a derived file HEAD does not have yet, which `git diff HEAD` never lists: a writer's first
 * output (state-defaults.json, 2026-12) sat untracked, claimed by no landing, and was left out of the land's commit.
 */
export const derivedChanges = async (dir: string, git: GitRunner): Promise<readonly string[]> => {
    const [changed, added] = await Promise.all([
        git(dir, ["diff", "--name-only", "--no-renames", "-z", "HEAD", ...DERIVED]),
        git(dir, ["ls-files", "--others", "--exclude-standard", "-z", ...DERIVED]),
    ]);
    return [...materializedPaths(changed.stdout), ...materializedPaths(added.stdout)];
};

// The land's account of the files it moved or kept hidden, on the activity feed; one that cannot be written leaves the
// land standing and the log holding the account.
const tellUnhidden = async (deps: RederiveDeps, id: string, content: string): Promise<void> => {
    try {
        await deps.activity?.append({ direction: "system", type: "land.unhidden", content, conversationId: id });
    } catch (error) {
        deps.logger.warn({ err: error, id }, "land: the unhidden files' activity row could not be written");
    }
};

/** Said by every door a land goes through, once its lease is released: pnpm's reason for a lockfile it could not write;
 *  and the derived files it left out handed to that tree's writers, in the background (scheduleRederive). */
export const afterLand = (
    deps: RederiveDeps,
    id: string,
    outcome: Pick<LandOutcome, "lockfileFailures" | "rederive" | "unhidden">,
): void => {
    for (const { repo, reason } of outcome.lockfileFailures ?? []) {
        deps.logger.warn({ id, repo, reason }, "agents: lockfile could not be regenerated for a changed manifest");
    }
    for (const unhidden of outcome.unhidden ?? []) {
        const content = unhiddenSentences(unhidden).join(" ");
        deps.logger.info({ id, repo: unhidden.repo, moved: unhidden.moved, kept: unhidden.kept }, `land: ${content}`);
        void tellUnhidden(deps, id, content);
    }
    if (outcome.rederive !== undefined && outcome.rederive.length > 0) {
        scheduleRederive(deps, id, outcome.rederive);
    }
};
