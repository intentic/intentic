import { createHash } from "node:crypto";
import { lstat, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { defaultGit, gitProcessRunning, type GitRunner, STALE_LOCK_MS } from "@intentic/base/git";
import type { Logger } from "pino";
import type { Chore } from "../../system/chore-clock.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import type { WorkspacePaths } from "../../workspace/workspace.js";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import { repairShallow } from "./shallow-repair.js";
import type { GitQuietProbe } from "./stale-git-locks.js";

// Git housekeeping the daemon runs itself, since a sandbox has no systemd/cron for `git maintenance start` to register
// with. Runs the four incremental tasks below, not `gc` (can stall a live git command; git-gc.ts runs it daily while no
// turn is live) or `--auto` (tuned for repos that grow at human speed, not one branch per turn). A repository nothing
// has written to since its last pass is skipped without a git (2026-12-07): each pass that finishes leaves a stamp of
// what the repository read as after it, which the next compares with first, so an idle workspace spawns none.

// The clock's unit, spelled here: a value import from system/ would close a cycle (system/ imports git/).
const HOUR_MS = 60 * 60_000;

// One run per task: a combined multi-task run sorts tasks by selection order descending, reversing this list.
const TASKS = ["pack-refs", "commit-graph", "loose-objects", "incremental-repack"] as const;

// git treats a packless object store as an ERROR for `incremental-repack`, not nothing to do; a repo with zero objects
// (never committed into) stays packless forever, so this is checked first.
const packCount = async (dir: string, git: GitRunner): Promise<number> => {
    const { stdout } = await git(dir, ["count-objects", "-v"]);
    return Number(/^packs: (\d+)$/m.exec(stdout)?.[1] ?? 0);
};

// The precondition rides with the task that needs it, so failing to ASK fails only that task too.
const runTask = async (dir: string, task: (typeof TASKS)[number], git: GitRunner): Promise<void> => {
    if (task === "incremental-repack" && (await packCount(dir, git)) === 0) {
        return;
    }
    await git(dir, ["maintenance", "run", "--quiet", `--task=${task}`]);
};

// The stamp a pass leaves in a checkout's own admin dir once every task there has run: the repository as it read just
// after (repoFingerprint). In the admin dir rather than the common one, so two checkouts of one repository, whose HEADs
// differ, do not overwrite each other's; it is on the disk the repository is, so a restart keeps it.
const STAMP = "intentic-maintained";

// The folders right inside `dir`; none when it is missing (a repository with no loose refs).
const foldersIn = async (dir: string): Promise<string[]> =>
    ((await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [])
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(dir, entry.name));

// Every folder under `dir`, itself first, depth first.
const foldersUnder = async (dir: string): Promise<string[]> => {
    const below = await Promise.all((await foldersIn(dir)).map(foldersUnder));
    return [dir, ...below.flat()];
};

/**
 * What a pass works on, read off the disk without a spawn: HEAD, packed-refs, every folder of the loose refs (a ref
 * written, moved or deleted is renamed into place there) and the object store's folders (a loose object lands in its
 * fan-out folder, a pack in pack/), each by its mtime and size, hashed. It changes with every write git makes to them,
 * and with nothing else; a pass's own writes are in the stamp it leaves, which is read after them. The store's own folder
 * is not among them: a fan-out folder made in it is a line of its own here, and what else moves its mtime is a lock
 * (maintenance.lock, taken after every fetch and commit that had nothing to maintain).
 */
const repoFingerprint = async (gitDir: string): Promise<string> => {
    const commonDir = await commonDirOf(gitDir);
    const objects = join(commonDir, "objects");
    const paths = [
        join(gitDir, "HEAD"),
        join(commonDir, "packed-refs"),
        ...(await foldersUnder(join(commonDir, "refs"))),
        ...(await foldersIn(objects)).toSorted(),
    ];
    const lines = await Promise.all(
        paths.map(async (path) => {
            const stats = await stat(path).catch(undefinedIfMissing);
            return `${path} ${stats === undefined ? "-" : `${String(stats.mtimeMs)} ${String(stats.size)}`}`;
        }),
    );
    return createHash("sha256").update(lines.join("\n")).digest("hex");
};

// Whether the repository behind `gitDir` reads as its last finished pass left it.
const unmovedSincePass = async (gitDir: string): Promise<boolean> => {
    const stamp = await readFile(join(gitDir, STAMP), "utf8").catch(undefinedIfMissing);
    return stamp !== undefined && stamp.trim() === (await repoFingerprint(gitDir));
};

/**
 * Whether a `maintenance run` in this checkout's repository would do anything (2026-10-05). git takes
 * objects/maintenance.lock for every run and, with `--quiet`, skips without a word while it exists: a lock left by a run
 * that was killed made every later one a silent no-op. A lock younger than STALE_LOCK_MS is a run in progress, so this
 * one is skipped and says so; an older one no running git can hold (@intentic/base/git locks.ts) is removed, logged, and the
 * run goes ahead; an older one a git may hold is left, and the skip is logged.
 */
export const maintenanceMayRun = async (
    dir: string,
    repo: string,
    logger: Pick<Logger, "info" | "warn">,
    probe: GitQuietProbe = {},
): Promise<boolean> => {
    const gitDir = await gitDirOf(dir);
    // Not a repository git can find from here: the run itself fails, and that failure is logged where it happens.
    if (gitDir === undefined) {
        return true;
    }
    const lock = join(await commonDirOf(gitDir), "objects", "maintenance.lock");
    const stats = await lstat(lock).catch(undefinedIfMissing);
    if (stats === undefined) {
        return true;
    }
    const ageMs = (probe.now ?? Date.now)() - stats.mtimeMs;
    const ageMinutes = Math.round(ageMs / 60_000);
    if (ageMs <= STALE_LOCK_MS) {
        logger.info({ repo, ageMinutes }, "git maintenance: another run holds the lock, this one is skipped");
        return false;
    }
    const running = await (probe.gitRunning ?? gitProcessRunning)();
    if (running !== false) {
        logger.warn(
            { repo, lock, ageMinutes, git: running === true ? "running" : "unknown" },
            "git maintenance: an old maintenance.lock a git may still hold, skipped",
        );
        return false;
    }
    await rm(lock, { force: true });
    logger.warn({ repo, lock, ageMinutes }, "git maintenance: removed a stale maintenance.lock no git was holding");
    return true;
};

// A stamp that cannot be written costs only the skip: that repository runs again next hour, as it always did.
const stampPass = async (gitDir: string, repo: string, logger: Pick<Logger, "debug">): Promise<void> => {
    try {
        await writeFile(join(gitDir, STAMP), `${await repoFingerprint(gitDir)}\n`);
    } catch (error) {
        logger.debug({ err: error, repo }, "git maintenance: could not stamp the pass, the repository runs again next hour");
    }
};

// Sequential across repos on purpose (IO-bound, user is working live); best-effort per task, so one unmaintainable repo
// never stops the rest or reaches the caller.
export const runGitMaintenance = async (
    workspace: WorkspacePaths,
    logger: Logger,
    git: GitRunner = defaultGit,
    probe: GitQuietProbe = {},
): Promise<void> => {
    try {
        for (const repo of ["root", ...(await discoverRepos(workspace.root))]) {
            const dir = repo === "root" ? workspace.root : join(workspace.root, repo);
            // A cut that hides history still on disk is undone before anything reads the repo as shallow (shallow-repair.ts).
            await repairShallow(dir, repo, logger, git);
            // No repository here (a workspace root nobody made one in, a pointer whose repository is gone): nothing to
            // maintain, where every task used to fail each hour, or reach a repository above the workspace.
            const gitDir = await gitDirOf(dir);
            // allow(silent-catch): a stamp or folder that cannot be read is a repository that may have moved, so it runs.
            if (gitDir === undefined || (await unmovedSincePass(gitDir).catch(() => false))) {
                continue;
            }
            const mayRun = await maintenanceMayRun(dir, repo, logger, probe).catch((error: Error) => {
                logger.warn({ err: error, repo }, "git maintenance: could not read the maintenance lock, running anyway");
                return true;
            });
            if (!mayRun) {
                continue;
            }
            let finished = true;
            for (const task of TASKS) {
                await runTask(dir, task, git).catch((error: Error) => {
                    finished = false;
                    logger.warn({ err: error, repo, task }, "git maintenance: task failed");
                });
            }
            // Only a pass every task finished is stamped: one a task failed in, or the lock held back, runs again next
            // hour as it always did. A write that lands while the pass runs is read into the stamp; its loose objects
            // wait for the next write to set a pass off, or the daily gc.
            if (finished) {
                await stampPass(gitDir, repo, logger);
            }
        }
    } catch (error) {
        logger.warn({ err: error }, "git maintenance: the pass failed");
    }
};

export interface GitMaintenanceChoreDeps {
    readonly workspace: WorkspacePaths;
    readonly logger: Logger;
}

// The hourly pass as a chore on the housekeeping clock; held for nothing, as it always ran, and each repository in it
// skipped while nothing has written to it since its last pass.
export const gitMaintenanceChore = (deps: GitMaintenanceChoreDeps): Chore => ({
    name: "git-maintenance",
    everyMs: HOUR_MS,
    run: () => runGitMaintenance(deps.workspace, deps.logger),
});
