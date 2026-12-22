import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { observeGitCommands } from "@intentic/base/git";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createLogger } from "../logger.js";
import { workspacePaths } from "../workspace/workspace.js";
import { useCheckoutFeed } from "../git/feed/checkout-feed.js";
import { createWorkspaceHistory, type HistoryGitRunner } from "./history.js";
import { historySlice } from "./history-slice.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";

const exec = promisify(execFile);
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const tempDirs: string[] = [];
const tempBase = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-history-"));
    tempDirs.push(dir);
    return dir;
};
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// The first arg that isn't a -c config pair: the git subcommand a recorded call ran.
const subcommand = (args: readonly string[]): string => {
    for (let index = 0; index < args.length; index++) {
        if (args[index] === "-c") {
            index++;
            continue;
        }
        return args[index] ?? "";
    }
    return "";
};

// Root-scope-only history over a fake git modeling refs/snapshots/head and commit trees in memory. The scope git dir is
// pre-created so ensureScope skips `init --bare` (the fake creates no real dirs).
const fakeHistory = async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(work, { recursive: true });
    await mkdir(join(historyRoot, "scopes", "root.git", "info"), { recursive: true });

    const calls: string[][] = [];
    let head: string | undefined;
    let tree = "tree-1";
    let commits = 0;
    const trees = new Map<string, string>();
    // Whether the next read of the head ref fails as a git that could not run at all, rather than answering.
    let headReadFails = false;
    // `rev-parse -q --verify` on a name that resolves to nothing: silent, exit 1.
    const unresolved = (): Error => Object.assign(new Error("Command failed: git rev-parse"), { code: 1 });
    const git: HistoryGitRunner = async (args) => {
        calls.push([...args]);
        const out = (stdout: string) => ({ stdout, stderr: "" });
        switch (subcommand(args)) {
            case "write-tree":
                return out(`${tree}\n`);
            case "rev-parse": {
                const rev = args.at(-1) ?? "";
                if (rev === "refs/snapshots/head") {
                    if (headReadFails) {
                        headReadFails = false;
                        throw Object.assign(new Error("spawn git EAGAIN"), { code: "EAGAIN" });
                    }
                    if (head === undefined) {
                        throw unresolved();
                    }
                    return out(`${head}\n`);
                }
                const resolved = trees.get(rev.replace("^{tree}", "").replace("^", ""));
                if (resolved === undefined) {
                    throw unresolved();
                }
                return out(`${resolved}\n`);
            }
            case "commit-tree": {
                const sha = `c${++commits}`;
                trees.set(sha, args[args.indexOf("commit-tree") + 1] ?? "");
                return out(`${sha}\n`);
            }
            case "update-ref":
                head = args.at(-1);
                return out("");
            case "log":
                if (head === undefined) {
                    throw new Error("unknown ref");
                }
                // -z record: sha␟seconds␟subject␟body, NUL-terminated.
                return out(`${head}\x1f1000\x1fsnapshot snap-1 turn\x1f\0`);
            default:
                return out("");
        }
    };
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger }, git);
    return {
        history,
        calls,
        work,
        setTree: (next: string) => (tree = next),
        failHeadRead: () => (headReadFails = true),
        head: () => head,
    };
};

test("snapshot commits parentless first, skips an unchanged tree, then parents on the previous snapshot", async () => {
    const { history, calls, setTree } = await fakeHistory();

    const first = await history.snapshot("turn");
    expect(first).toEqual(expect.any(String));
    const commitCalls = () => calls.filter((call) => call.includes("commit-tree"));
    expect(commitCalls()).toHaveLength(1);
    expect(commitCalls()[0]).not.toContain("-p");
    expect(commitCalls()[0]?.join(" ")).toContain(`snapshot ${first} turn`);
    expect(calls.some((call) => call.includes("update-ref") && call.includes("refs/snapshots/head") && call.includes("c1"))).toBe(true);

    expect(await history.snapshot("interval")).toBeUndefined();
    expect(commitCalls()).toHaveLength(1);

    setTree("tree-2");
    expect(await history.snapshot("interval")).toEqual(expect.any(String));
    expect(commitCalls()).toHaveLength(2);
    expect(commitCalls()[1]?.join(" ")).toContain("-p c1");
});

// The interval sweep reads netd's change count first: an untouched checkout costs it no `git add -A` walk, while a
// turn's or a person's snapshot always runs.
test("an interval sweep skips a checkout whose change count has not moved since its last snapshot", async () => {
    const { history, calls, setTree, work } = await fakeHistory();
    const generations = new Map([[work, 1]]);
    useCheckoutFeed({ generation: async (dir) => generations.get(dir) });
    try {
        const adds = () => calls.filter((call) => subcommand(call) === "add").length;
        await history.snapshot("interval");
        expect(adds()).toBe(1);
        setTree("tree-2");
        expect(await history.snapshot("interval")).toBeUndefined();
        expect(adds()).toBe(1);
        expect(await history.snapshot("turn")).toEqual(expect.any(String));
        expect(adds()).toBe(2);
        generations.set(work, 2);
        setTree("tree-3");
        expect(await history.snapshot("interval")).toEqual(expect.any(String));
        expect(adds()).toBe(3);
    } finally {
        useCheckoutFeed(undefined);
    }
});

test("a head ref git could not read leaves the timeline standing rather than restarting it parentless", async () => {
    const { history, calls, setTree, failHeadRead, head } = await fakeHistory();
    await history.snapshot("turn");
    const commitCalls = () => calls.filter((call) => call.includes("commit-tree"));

    setTree("tree-2");
    failHeadRead();
    expect(await history.snapshot("interval")).toBeUndefined();
    expect(commitCalls()).toHaveLength(1);
    expect(head()).toBe("c1");

    expect(await history.snapshot("interval")).toEqual(expect.any(String));
    expect(commitCalls()[1]?.join(" ")).toContain("-p c1");
    expect(head()).toBe("c2");
});

test("groups are cached between reads and recomputed only after a changed snapshot", async () => {
    const { history, calls, setTree } = await fakeHistory();
    await history.snapshot("turn");
    const logCount = () => calls.filter((call) => subcommand(call) === "log").length;

    // One `git log` per known scope; here just root, so the first read costs exactly one.
    await history.list();
    const afterFirst = logCount();
    expect(afterFirst).toBe(1);

    await history.list();
    await history.diff("snap-1");
    await history.fileDiff("snap-1", "root", "hello.txt");
    expect(logCount()).toBe(afterFirst);

    setTree("tree-2");
    expect(await history.snapshot("interval")).toEqual(expect.any(String));
    await history.list();
    expect(logCount()).toBe(afterFirst + 1);
});

test("notifyUserWrite debounces a burst of pings into ONE user-triggered snapshot", async () => {
    const { history, calls } = await fakeHistory();
    // Fake timers for the debounce only; a same-tree snapshot after resuming real timers serves as the barrier.
    jest.useFakeTimers();
    try {
        history.notifyUserWrite();
        history.notifyUserWrite();
        history.notifyUserWrite();
        await advanceTimersByTimeAsync(2_100);
    } finally {
        jest.useRealTimers();
    }
    await history.snapshot("interval");
    const commits = calls.filter((call) => call.includes("commit-tree"));
    expect(commits).toHaveLength(1);
    expect(commits[0]?.join(" ")).toMatch(/snapshot \S+ user/);
});

test("with a change feed, the interval sweep runs once at start and then only after a reported change, arming nothing while quiet", async () => {
    const { history, calls } = await fakeHistory();
    let report: (() => void) | undefined;
    let listening = true;
    // Each direct snapshot queues behind any sweep in flight, so awaiting one counts every sweep before it, plus itself.
    const sweepsBefore = async (): Promise<number> => {
        await history.snapshot("interval");
        return calls.filter((call) => subcommand(call) === "write-tree").length - 1;
    };
    jest.useFakeTimers();
    try {
        history.start((changed) => {
            report = changed;
            return () => {
                listening = false;
            };
        });
        expect(await sweepsBefore()).toBe(1);
        await advanceTimersByTimeAsync(3 * 60_000);
        expect(jest.getTimerCount()).toBe(0);
        expect(await sweepsBefore()).toBe(2);
        report?.();
        await advanceTimersByTimeAsync(60_000);
        expect(await sweepsBefore()).toBe(4);
    } finally {
        history.stop();
        jest.useRealTimers();
    }
    expect(listening).toBe(false);
});

test("integration: a restore puts back an executable bit a snapshot saw", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(work, { recursive: true });
    await writeFile(join(work, "run.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });
    const saved = await history.snapshot("turn");
    await writeFile(join(work, "run.sh"), "changed\n");
    await chmod(join(work, "run.sh"), 0o644);
    expect(await history.restore(saved ?? "")).toBe(true);
    expect((await stat(join(work, "run.sh"))).mode & 0o111).not.toBe(0);
});

test("restore runs read-tree → clean → checkout-index in order, with a safety snapshot first", async () => {
    const { history, calls } = await fakeHistory();
    await history.snapshot("turn");
    calls.length = 0;

    expect(await history.restore("snap-1")).toBe(true);
    const order = calls.map(subcommand);
    const readTree = order.indexOf("read-tree");
    expect(order.indexOf("add")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("add")).toBeLessThan(readTree);
    expect(readTree).toBeLessThan(order.indexOf("clean"));
    expect(order.indexOf("clean")).toBeLessThan(order.indexOf("checkout-index"));

    expect(await history.restore("nope")).toBe(false);
});

test("repoGitDir derives the protected git dir path, URI-encoding nested ids", () => {
    expect(repoGitDir("/history", "intent")).toBe("/history/gits/intent");
    expect(repoGitDir("/history", "clients/foo")).toBe("/history/gits/clients%2Ffoo");
});

test("integration: snapshot, diff, and restore a workspace with a nested repo and secrets", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const intent = join(work, "intent");
    await mkdir(intent, { recursive: true });
    await writeFile(join(work, "hello.txt"), "one\n");
    await writeFile(join(work, ".env"), "SECRET=x\n");
    await writeFile(join(intent, "deploy.config.ts"), "v1\n");

    // Real nested repo with its own commit, whose branch/HEAD must survive everything below.
    const sh = async (cwd: string, ...args: string[]) => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
    await sh(intent, "init", "-q");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    const nestedHead = await sh(intent, "rev-parse", "HEAD");

    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });
    const first = await history.snapshot("user");
    expect(first).toEqual(expect.any(String));

    // An interval capture between the two labeled checkpoints; the turn's diff must span it.
    await writeFile(join(work, "hello.txt"), "two\n");
    const hidden = await history.snapshot("interval");
    expect(hidden).toEqual(expect.any(String));

    await writeFile(join(work, "later.txt"), "junk\n");
    await writeFile(join(intent, "deploy.config.ts"), "v2\n");
    const second = await history.snapshot("turn", "  Fix the\n\tgreeting  ");
    expect(second).toEqual(expect.any(String));

    const listed = await history.list();
    expect(listed.map((snapshot) => snapshot.id)).not.toContain(hidden);
    expect(await history.diff(hidden ?? "")).toBeUndefined();
    expect(listed.find((snapshot) => snapshot.id === second)?.label).toBe("Fix the greeting");

    const changes = await history.diff(second ?? "");
    expect(changes).toContainEqual({ scope: "root", path: "hello.txt", status: "modified" });
    expect(changes).toContainEqual({ scope: "root", path: "later.txt", status: "added" });
    expect(changes).toContainEqual({ scope: "intent", path: "deploy.config.ts", status: "modified" });
    expect(changes?.some((change) => change.path.includes(".env"))).toBe(false);

    expect(await history.fileDiff(second ?? "", "root", "hello.txt")).toEqual({ before: "one\n", after: "two\n" });

    expect(await history.restore(first ?? "")).toBe(true);
    expect(await readFile(join(work, "hello.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(work, "later.txt"))).toBe(false);
    expect(await readFile(join(intent, "deploy.config.ts"), "utf8")).toBe("v1\n");
    expect(await readFile(join(work, ".env"), "utf8")).toBe("SECRET=x\n");
    expect(await sh(intent, "rev-parse", "HEAD")).toBe(nestedHead);

    const snapshots = await history.list();
    expect(snapshots.map((snapshot) => snapshot.id)).toContain(first ?? "");
    expect(snapshots.map((snapshot) => snapshot.trigger)).toContain("restore");
});

// Commit times are whole seconds off a clock that can be stepped back (a VM's, resynced); the timeline follows each
// scope's parent chain, so a checkpoint taken after a step is still the newer one, and diffs against the one before it.
test("integration: a checkpoint taken after the clock stepped back still diffs against the one before it", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const intent = join(work, "intent");
    await mkdir(intent, { recursive: true });
    await writeFile(join(work, "hello.txt"), "one\n");
    await writeFile(join(intent, "deploy.config.ts"), "v1\n");
    const sh = async (cwd: string, ...args: string[]) => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
    await sh(intent, "init", "-q");
    await sh(intent, "add", "-A");
    await sh(intent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");

    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot: join(base, "history"), logger });
    const now = Math.floor(Date.now() / 1000);
    try {
        // The time git stamps a snapshot's commits with, read from the environment the history's git inherits.
        process.env["GIT_COMMITTER_DATE"] = `${now + 60} +0000`;
        const first = await history.snapshot("user");
        process.env["GIT_COMMITTER_DATE"] = `${now} +0000`;
        await writeFile(join(work, "hello.txt"), "two\n");
        await writeFile(join(intent, "deploy.config.ts"), "v2\n");
        const second = await history.snapshot("turn");

        expect((await history.list()).map((snapshot) => snapshot.id)).toEqual([second ?? "", first ?? ""]);
        const changes = await history.diff(second ?? "");
        expect(changes).toHaveLength(2);
        expect(changes).toContainEqual({ scope: "root", path: "hello.txt", status: "modified" });
        expect(changes).toContainEqual({ scope: "intent", path: "deploy.config.ts", status: "modified" });
    } finally {
        delete process.env["GIT_COMMITTER_DATE"];
    }
});

test("integration: a nested repo scopes under its slash id and restores after deletion", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const nested = join(work, "clients", "foo");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "readme.md"), "v1\n");
    const sh = async (cwd: string, ...args: string[]) => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
    await sh(nested, "init", "-q");
    await sh(nested, "add", "-A");
    await sh(nested, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");

    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });
    const first = await history.snapshot("user");
    expect(first).toEqual(expect.any(String));
    // The slash in a nested repo's id is URI-encoded in its bare scope dir name.
    expect(existsSync(join(historyRoot, "scopes", "clients%2Ffoo.git"))).toBe(true);

    await writeFile(join(nested, "readme.md"), "v2\n");
    const second = await history.snapshot("turn");
    expect(await history.diff(second ?? "")).toContainEqual({ scope: "clients/foo", path: "readme.md", status: "modified" });

    // Deleting the whole repo leaves its bare scope dir intact; restore rebuilds the files from it.
    await rm(nested, { recursive: true, force: true });
    expect(await history.restore(first ?? "")).toBe(true);
    expect(await readFile(join(nested, "readme.md"), "utf8")).toBe("v1\n");
});

// Heal is for accidents; a deletion reaps the parked git dir to /history/trash instead of resurrecting it.
test("integration: heal rewrites an accidentally deleted pointer; deletions reap the parked git dir", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const sh = async (cwd: string, ...args: string[]) => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
    await mkdir(join(historyRoot, "gits"), { recursive: true });
    const makeRepo = async (name: string): Promise<string> => {
        const dir = join(work, name);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "readme.md"), "v1\n");
        await sh(dir, "init", "-q", "--separate-git-dir", repoGitDir(historyRoot, name));
        await sh(dir, "add", "-A");
        await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
        return dir;
    };
    const keep = await makeRepo("keep");
    const gone = await makeRepo("gone");
    const emptied = await makeRepo("emptied");
    const lingering = await makeRepo("lingering");
    // A non-repo tool-state dir beside the git dirs; must not enter the reap loop.
    await mkdir(join(historyRoot, "gits", ".turbo", "cache"), { recursive: true });
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });

    // keep: only the pointer is missing; the tracked file is still there, so it heals.
    await rm(join(keep, ".git"));
    // gone: the whole worktree is gone, so it reaps outright.
    await rm(gone, { recursive: true, force: true });
    // emptied: tracked files and pointer both gone; only an ignored remnant keeps the dir alive, so it reaps.
    await rm(join(emptied, "readme.md"));
    await rm(join(emptied, ".git"));
    await mkdir(join(emptied, "node_modules"), { recursive: true });
    // lingering: pointer survives (sync can't remove ignored paths); held one grace cycle, then reaped.
    await rm(join(lingering, "readme.md"));
    await mkdir(join(lingering, "node_modules"), { recursive: true });

    await history.snapshot("interval");
    expect(await readFile(join(keep, ".git"), "utf8")).toContain(repoGitDir(historyRoot, "keep"));
    expect(existsSync(repoGitDir(historyRoot, "keep"))).toBe(true);
    expect(existsSync(repoGitDir(historyRoot, "gone"))).toBe(false);
    expect(existsSync(repoGitDir(historyRoot, "emptied"))).toBe(false);
    // Within the grace window: nothing reaped yet, and the pointer is not healed away either.
    expect(existsSync(repoGitDir(historyRoot, "lingering"))).toBe(true);

    // Grace window elapses; only Date.now is mocked, git still runs for real.
    const realNow = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(realNow + 120_000);
    try {
        await history.snapshot("interval");
    } finally {
        jest.restoreAllMocks();
    }
    expect(existsSync(repoGitDir(historyRoot, "lingering"))).toBe(false);
    expect(existsSync(join(lingering, ".git"))).toBe(false);
    expect(existsSync(join(historyRoot, "gits", ".turbo", "cache"))).toBe(true);

    // Reaped git dirs land in trash, recoverable, never erased.
    const trash = await readdir(join(historyRoot, "trash"));
    expect(trash.some((entry) => entry.startsWith("gone-"))).toBe(true);
    expect(trash.some((entry) => entry.startsWith("emptied-"))).toBe(true);
    expect(trash.some((entry) => entry.startsWith("lingering-"))).toBe(true);
    expect(trash.some((entry) => entry.startsWith(".turbo-"))).toBe(false);
});

// What one call asked git for, the subcommands in order.
const askedBy = async (run: () => Promise<unknown>): Promise<string[]> => {
    const asked: string[] = [];
    observeGitCommands(({ args }) => void asked.push(subcommand(args)));
    try {
        await run();
    } finally {
        observeGitCommands(() => undefined);
    }
    return asked;
};

test("integration: a checkout with nothing to stage costs one git process, and every kind of change is still taken", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(join(work, "bin"), { recursive: true });
    await writeFile(join(work, "hello.txt"), "one\n");
    await writeFile(join(work, "gone.txt"), "here\n");
    await writeFile(join(work, "bin", "run.sh"), "#!/bin/sh\n", { mode: 0o644 });
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });
    const first = await history.snapshot("user");

    const nothing = ["ls-files"];
    expect(await askedBy(() => history.snapshot("interval"))).toEqual(nothing);
    expect(await history.snapshot("turn")).toBeUndefined();
    // Written again as it was: nothing for a snapshot to hold.
    await writeFile(join(work, "hello.txt"), "one\n");
    expect(await history.snapshot("interval")).toBeUndefined();

    const changes: readonly (readonly [string, () => Promise<unknown>, object])[] = [
        ["an edit", () => writeFile(join(work, "hello.txt"), "two\n"), { path: "hello.txt", status: "modified" }],
        ["a new file", () => writeFile(join(work, "new.txt"), "new\n"), { path: "new.txt", status: "added" }],
        ["a deletion", () => rm(join(work, "gone.txt")), { path: "gone.txt", status: "deleted" }],
        ["an executable bit", () => chmod(join(work, "bin", "run.sh"), 0o755), { path: "bin/run.sh", status: "modified" }],
    ];
    for (const [, change, expected] of changes) {
        await change();
        const id = await history.snapshot("turn");
        expect(await history.diff(id ?? "")).toEqual([expect.objectContaining(expected)]);
        expect(await askedBy(() => history.snapshot("interval"))).toEqual(nothing);
    }

    // A restore writes the index itself; what it left is taken, and the sweep after it finds nothing.
    expect(await history.restore(first ?? "")).toBe(true);
    expect(await readFile(join(work, "hello.txt"), "utf8")).toBe("one\n");
    expect((await history.list())[0]?.trigger).toBe("restore");
    expect(await askedBy(() => history.snapshot("interval"))).toEqual(nothing);
});

test("integration: an index or a head moved by another process is not taken for the last snapshot's", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(work, { recursive: true });
    await writeFile(join(work, "hello.txt"), "one\n");
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger });
    await history.snapshot("turn");
    await writeFile(join(work, "hello.txt"), "two\n");
    await history.snapshot("turn");
    const scope = join(historyRoot, "scopes", "root.git");
    const sh = async (...args: string[]) =>
        (await exec("git", args, { cwd: work, env: { ...process.env, GIT_DIR: scope, GIT_WORK_TREE: work, GIT_INDEX_FILE: join(scope, "snapshot.index") } })).stdout.trim();
    const recorded = () => sh("show", "refs/snapshots/head:hello.txt");

    // The head put back to the first snapshot: nothing to stage, and yet the newest snapshot no longer holds the file.
    await sh("update-ref", "refs/snapshots/head", "refs/snapshots/head~1");
    expect(await recorded()).toBe("one");
    expect(await history.snapshot("interval")).toEqual(expect.any(String));
    expect(await recorded()).toBe("two");

    // The index staged with a change by someone else: again nothing left to stage, and a tree no snapshot has.
    await writeFile(join(work, "hello.txt"), "three\n");
    await sh("add", "-A");
    expect(await history.snapshot("interval")).toEqual(expect.any(String));
    expect(await recorded()).toBe("three");
});

// netd counts what git would see change, and git ignores what the project's own exclude file names; a snapshot does not.
test("integration: a file only the project's own exclude file hides is still taken, within ten minutes of the count standing still", async () => {
    const base = await tempBase();
    const work = join(base, "work");
    const project = join(work, "app");
    await mkdir(project, { recursive: true });
    await exec("git", ["-C", project, "init", "-q"]);
    await writeFile(join(project, "a.txt"), "a\n");
    const history = createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot: join(base, "history"), logger });
    useCheckoutFeed({ generation: async () => 1 });
    const start = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(start);
    const sweepAt = async (minutes: number): Promise<string[]> => {
        clock.mockReturnValue(start + minutes * 60_000);
        return askedBy(() => history.snapshot("interval"));
    };
    try {
        await history.snapshot("interval");
        // The dependency dirs the daemon writes there itself are left out of the scope as well: the count stands for good.
        await writeFile(join(project, ".git", "info", "exclude"), "# a note\nnode_modules/\n/.venv\n");
        expect(await sweepAt(60)).toEqual([]);

        await writeFile(join(project, ".git", "info", "exclude"), "node_modules/\nnotes/\n");
        await mkdir(join(project, "notes"));
        await writeFile(join(project, "notes", "mine.md"), "kept out of git\n");
        expect(await sweepAt(61)).toContain("commit-tree");
        const [group] = await exec("git", ["--git-dir", join(base, "history", "scopes", "app.git"), "ls-tree", "-r", "--name-only", "refs/snapshots/head"]).then(
            ({ stdout }) => [stdout.trim().split("\n")],
        );
        expect(group).toContain("notes/mine.md");
        await writeFile(join(project, "notes", "mine.md"), "again\n");
        expect(await sweepAt(65)).toEqual([]);
        expect(await sweepAt(72)).toContain("commit-tree");
    } finally {
        clock.mockRestore();
        useCheckoutFeed(undefined);
    }
});

test("integration: checkpoints of one conversation checkout asked for together queue, and a later one follows them", async () => {
    const base = await tempBase();
    const [work, checkout, historyRoot] = [join(base, "work"), join(base, "checkout"), join(base, "history")];
    await mkdir(work, { recursive: true });
    await mkdir(checkout, { recursive: true });
    await writeFile(join(checkout, "a.txt"), "one\n");
    // SAFETY: the slice reads these three of the core it is handed, and the history root alone of the config.
    const { history } = historySlice.build({ config: { historyRoot }, workspace: workspacePaths(work), logger } as never);
    await Promise.all([history.checkpointIn(checkout, "conv", "first"), history.checkpointIn(checkout, "conv", "beside it")]);
    await writeFile(join(checkout, "a.txt"), "two\n");
    await history.checkpointIn(checkout, "conv", "second");
    const scope = join(historyRoot, "checkout-history", "conv", encodeURIComponent(checkout), "scopes", "root.git");
    expect((await exec("git", ["--git-dir", scope, "log", "--format=%b", "refs/snapshots/head"])).stdout.split("\n").filter((line) => line !== "")).toEqual(["second", "first"]);
});
