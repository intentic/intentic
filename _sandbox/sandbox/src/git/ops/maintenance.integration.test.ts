import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { createLogger } from "../../logger.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { runGitMaintenance } from "./maintenance.js";

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A workspace root with one nested repo: enough to prove the pass reaches BOTH, which is the whole of its job. Each has
// a git dir on disk, the nested one out of tree as the daemon keeps it; what is in them is the stand-in git's to answer.
const setup = async (): Promise<string> => {
    const work = await mkdtemp(join(tmpdir(), "intentic-maintenance-"));
    tempDirs.push(work);
    const gitDir = await mkdtemp(join(tmpdir(), "intentic-maintenance-gitdir-"));
    tempDirs.push(gitDir);
    await mkdir(join(work, ".git"));
    await mkdir(join(work, "intent"), { recursive: true });
    await writeFile(join(work, "intent", ".git"), `gitdir: ${gitDir}\n`);
    return work;
};

// A repo that already holds a pack, so incremental-repack's precondition is met and the full set runs.
const packed = { stdout: "count: 0\nsize: 0\nin-pack: 3\npacks: 1\n", stderr: "" };
const taskOf = (args: readonly string[]): string => String(args[3]);
const ALL_TASKS = ["--task=pack-refs", "--task=commit-graph", "--task=loose-objects", "--task=incremental-repack"];

test("maintenance runs the incremental task set over the root repo and every nested one", async () => {
    const work = await setup();
    const calls: { dir: string; args: readonly string[] }[] = [];

    await runGitMaintenance(workspacePaths(work), logger, async (dir, args) => {
        calls.push({ dir, args });
        return packed;
    });

    const maintenance = calls.filter((call) => call.args[0] === "maintenance");
    expect([...new Set(maintenance.map((call) => call.dir))]).toEqual([work, join(work, "intent")]);
    // ONE TASK PER INVOCATION, in this order: git runs a multi-`--task` command in REVERSE of the order given,
    // which put incremental-repack ahead of the loose-objects pass that gives it a pack to index at all. The
    // list itself is a decision too: `gc` is deliberately absent (it is the one task that can stall a live
    // turn), and every task named here is one --auto would have skipped or under-run.
    expect(maintenance.filter((call) => call.dir === work).map((call) => call.args)).toEqual(
        ALL_TASKS.map((task) => ["maintenance", "run", "--quiet", task]),
    );
});

test("a repo with no packs is never asked to write a multi-pack-index", async () => {
    const work = await setup();
    const ran: string[] = [];

    // What a freshly `git init`-ed repo reports: no objects at all, so loose-objects mints no pack either and
    // incremental-repack would fail with "no pack files to index" on this and every later sweep.
    await runGitMaintenance(workspacePaths(work), logger, async (_dir, args) => {
        if (args[0] === "count-objects") {
            return { stdout: "count: 0\nsize: 0\nin-pack: 0\npacks: 0\n", stderr: "" };
        }
        ran.push(taskOf(args));
        return { stdout: "", stderr: "" };
    });

    expect(ran).not.toContain("--task=incremental-repack");
    expect(ran).toEqual([...ALL_TASKS.slice(0, 3), ...ALL_TASKS.slice(0, 3)]);
});

test("a repo that cannot be maintained never stops the ones that can", async () => {
    const work = await setup();
    const ran: string[] = [];

    await runGitMaintenance(workspacePaths(work), logger, async (dir, args) => {
        // The root repo is unreachable in every way, including the precondition read for incremental-repack.
        if (dir === work) {
            throw new Error("fatal: not a git repository");
        }
        if (args[0] === "count-objects") {
            return packed;
        }
        ran.push(taskOf(args));
        return { stdout: "", stderr: "" };
    });

    expect(ran).toEqual(ALL_TASKS);
});

test("one failing task costs only itself", async () => {
    const work = await setup();
    const ran: string[] = [];

    await runGitMaintenance(workspacePaths(work), logger, async (_dir, args) => {
        if (args[0] === "count-objects") {
            return packed;
        }
        if (taskOf(args) === "--task=commit-graph") {
            throw new Error("error: task 'commit-graph' failed");
        }
        ran.push(taskOf(args));
        return { stdout: "", stderr: "" };
    });

    const withoutCommitGraph = ALL_TASKS.filter((task) => task !== "--task=commit-graph");
    expect(ran).toEqual([...withoutCommitGraph, ...withoutCommitGraph]);
});

// It used to be, every hour, and every task failed: a root git cannot find a repository in, or only one above it.
test("a workspace root nobody made a repository in is never handed to git", async () => {
    const work = await mkdtemp(join(tmpdir(), "intentic-maintenance-none-"));
    tempDirs.push(work);
    const asked: string[] = [];
    await runGitMaintenance(workspacePaths(work), logger, async (_dir, args) => {
        asked.push(args.join(" "));
        return packed;
    });
    expect(asked).toEqual([]);
});

describe("a repository nothing has written to since its last pass", () => {
    const commit = (dir: string, ...args: string[]): void =>
        void execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
    // A real repository with one commit, as the workspace root is: the stamp is read off what real git writes.
    const realRepo = async (): Promise<string> => {
        const work = await mkdtemp(join(tmpdir(), "intentic-maintenance-real-"));
        tempDirs.push(work);
        commit(work, "init", "-q", "-b", "main");
        await writeFile(join(work, "f"), "1\n");
        commit(work, "add", "f");
        commit(work, "commit", "-qm", "one");
        return work;
    };
    // One pass through real git, answering what it asked git for; `fail` names a task that fails this time.
    const passOver = async (work: string, fail?: string): Promise<string[]> => {
        const asked: string[] = [];
        const recording: GitRunner = async (dir, args, env) => {
            asked.push(args.join(" "));
            if (fail !== undefined && args.includes(fail)) {
                throw new Error(`error: task '${fail}' failed`);
            }
            return defaultGit(dir, args, env);
        };
        await runGitMaintenance(workspacePaths(work), logger, recording);
        return asked;
    };

    test("is skipped without a git, and a commit, or a branch, sets the next pass off again", async () => {
        const work = await realRepo();
        expect(await passOver(work)).toContain("maintenance run --quiet --task=pack-refs");
        expect(await passOver(work)).toEqual([]);
        await writeFile(join(work, "f"), "2\n");
        commit(work, "commit", "-qam", "two");
        expect(await passOver(work)).toContain("maintenance run --quiet --task=loose-objects");
        expect(await passOver(work)).toEqual([]);
        commit(work, "branch", "side");
        expect(await passOver(work)).toContain("maintenance run --quiet --task=pack-refs");
        expect(await passOver(work)).toEqual([]);
    });

    // git takes and drops objects/maintenance.lock after every fetch that brought nothing, and the remote was fetched every
    // two minutes: that alone moved the store's folder, and no repository was ever skipped (2026-12-22).
    test("is skipped though git took its maintenance lock and found nothing to do, and not once an object lands", async () => {
        const work = await realRepo();
        await passOver(work);
        commit(work, "maintenance", "run", "--auto", "--quiet");
        await writeFile(join(work, ".git", "objects", "maintenance.lock"), "");
        await rm(join(work, ".git", "objects", "maintenance.lock"));
        expect(await passOver(work)).toEqual([]);
        // An object alone, no ref moved: in a fan-out folder of its own, or in one already there.
        execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: work, input: "loose\n" });
        expect(await passOver(work)).toContain("maintenance run --quiet --task=loose-objects");
    });

    test("is not, where a task failed in its last pass: that pass is run again", async () => {
        const work = await realRepo();
        expect(await passOver(work, "--task=commit-graph")).toContain("maintenance run --quiet --task=commit-graph");
        expect(await passOver(work)).toContain("maintenance run --quiet --task=commit-graph");
        expect(await passOver(work)).toEqual([]);
    });
});

// git takes objects/maintenance.lock for every run and skips, silently and exiting 0, while it exists: a lock left by a
// killed run made every later one a no-op nobody saw (2026-10-01 to 10-05 in this sandbox).
describe("a maintenance.lock in the way", () => {
    const MINUTE = 60_000;
    // The nested repo `intent`, its git dir out of tree as the daemon keeps it, holding a lock this old.
    const lockedRepo = async (ageMs: number): Promise<{ work: string; lock: string }> => {
        const work = await setup();
        const gitDir = await mkdtemp(join(tmpdir(), "intentic-maintenance-gitdir-"));
        tempDirs.push(gitDir);
        await mkdir(join(gitDir, "objects"), { recursive: true });
        await writeFile(join(work, "intent", ".git"), `gitdir: ${gitDir}\n`);
        const lock = join(gitDir, "objects", "maintenance.lock");
        await writeFile(lock, "");
        const at = new Date(Date.now() - ageMs);
        await utimes(lock, at, at);
        return { work, lock };
    };
    const ranIn = async (work: string, gitRunning: () => Promise<boolean | undefined>): Promise<string[]> => {
        const dirs: string[] = [];
        await runGitMaintenance(
            workspacePaths(work),
            logger,
            async (dir, args) => {
                if (args[0] === "maintenance") {
                    dirs.push(dir);
                }
                return packed;
            },
            { gitRunning },
        );
        return [...new Set(dirs)];
    };

    test("one older than ten minutes that no git holds is removed, and the run goes ahead", async () => {
        const { work, lock } = await lockedRepo(11 * MINUTE);
        expect(await ranIn(work, async () => false)).toEqual([work, join(work, "intent")]);
        expect(await Bun.file(lock).exists()).toBe(false);
    });

    test("one a running git may hold, or that /proc cannot rule out, stays, and that repo is skipped", async () => {
        for (const running of [true, undefined]) {
            const { work, lock } = await lockedRepo(11 * MINUTE);
            expect(await ranIn(work, async () => running)).toEqual([work]);
            expect(await Bun.file(lock).exists()).toBe(true);
        }
    });

    test("a fresh one is a run in progress: that repo is skipped and the lock left", async () => {
        const { work, lock } = await lockedRepo(MINUTE);
        expect(await ranIn(work, async () => false)).toEqual([work]);
        expect(await Bun.file(lock).exists()).toBe(true);
    });
});
