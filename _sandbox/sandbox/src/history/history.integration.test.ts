import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { newRepo, sh, silentLogger, tempDir, write } from "../git/git.testing.js";
import { useCheckoutFeed } from "../git/feed/checkout-feed.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";
import { workspacePaths } from "../workspace/workspace.js";
import { historyOf } from "./history.testing.js";
import { historySlice } from "./history-slice.js";

afterEach(() => {
    useCheckoutFeed(undefined);
    jest.restoreAllMocks();
});

// The subcommands one call asked git for, in order.
const askedBy = async (run: () => Promise<unknown>): Promise<string[]> => {
    const asked: string[] = [];
    observeGitCommands(({ args }) => void asked.push(args.find((arg, index) => arg !== "-c" && args[index - 1] !== "-c") ?? ""));
    try {
        await run();
    } finally {
        observeGitCommands(() => undefined);
    }
    return asked;
};

test("a workspace is snapshotted, diffed between the checkpoints a person sees, and restored whole; its repositories' own git and its secrets are left alone", async () => {
    const { work, history, scope } = await historyOf();
    await write(work, { "hello.txt": "one\n", ".env": "SECRET=x\n", "run.sh": "#!/bin/sh\n" });
    await chmod(join(work, "run.sh"), 0o755);
    const nested = await newRepo(join(work, "clients", "foo"), { "deploy.config.ts": "v1\n" });
    const head = await sh(nested, "rev-parse", "HEAD");
    const first = (await history.snapshot("user")) ?? "";
    expect(existsSync(scope("clients/foo"))).toBe(true);

    // A hidden capture between the two checkpoints: the later one's diff spans it.
    await write(work, { "hello.txt": "two\n" });
    const hidden = (await history.snapshot("interval")) ?? "";
    await write(work, { "later.txt": "junk\n", "run.sh": "changed\n" });
    await chmod(join(work, "run.sh"), 0o644);
    await write(nested, { "deploy.config.ts": "v2\n" });
    const second = (await history.snapshot("turn", "  Fix the\n\tgreeting  ")) ?? "";

    expect((await history.list()).map(({ id, label }) => [id, label])).toEqual([
        [second, "Fix the greeting"],
        [first, undefined],
    ]);
    expect(await history.diff(hidden)).toBeUndefined();
    expect(await history.diff(second)).toEqual(
        expect.arrayContaining([
            { scope: "root", path: "hello.txt", status: "modified" },
            { scope: "root", path: "later.txt", status: "added" },
            { scope: "clients/foo", path: "deploy.config.ts", status: "modified" },
        ]),
    );
    expect(await history.fileDiff(second, "root", "hello.txt")).toEqual({ before: "one\n", after: "two\n" });
    const blob = await history.fileBlob(second, "root", "hello.txt", "before");
    expect(await sh(work, "--git-dir", blob?.dir ?? "", "show", blob?.spec ?? "")).toBe("one");

    expect(await history.restore("nope")).toBe(false);
    expect(await history.restore(first)).toBe(true);
    expect(await readFile(join(work, "hello.txt"), "utf8")).toBe("one\n");
    expect((await stat(join(work, "run.sh"))).mode & 0o111).not.toBe(0);
    expect(existsSync(join(work, "later.txt"))).toBe(false);
    expect(await readFile(join(nested, "deploy.config.ts"), "utf8")).toBe("v1\n");
    expect(await readFile(join(work, ".env"), "utf8")).toBe("SECRET=x\n");
    expect(await sh(nested, "rev-parse", "HEAD")).toBe(head);

    // What stood before a restore is itself a checkpoint, once anything in it was not one yet; a deleted repository comes back.
    await rm(nested, { recursive: true, force: true });
    await write(work, { "unsaved.txt": "mine\n" });
    expect(await history.restore(second)).toBe(true);
    expect(await readFile(join(nested, "deploy.config.ts"), "utf8")).toBe("v2\n");
    const [, before] = await history.list();
    expect(before?.trigger).toBe("pre-restore");
    expect(await history.restore(before?.id ?? "")).toBe(true);
    expect(await readFile(join(work, "unsaved.txt"), "utf8")).toBe("mine\n");
});

// Commit times are whole seconds off a clock that can be stepped back (a VM's, resynced); the timeline follows each
// scope's parent chain, so a checkpoint taken after a step is still the newer one, and diffs against the one before it.
test("a checkpoint taken after the clock stepped back still diffs against the one before it", async () => {
    const { work, history } = await historyOf();
    const now = Math.floor(Date.now() / 1000);
    try {
        // The time git stamps a snapshot's commits with, read from the environment the history's git inherits.
        process.env["GIT_COMMITTER_DATE"] = `${now + 60} +0000`;
        await write(work, { "hello.txt": "one\n" });
        const first = await history.snapshot("user");
        process.env["GIT_COMMITTER_DATE"] = `${now} +0000`;
        await write(work, { "hello.txt": "two\n" });
        const second = await history.snapshot("turn");
        expect((await history.list()).map(({ id }) => id)).toEqual([second ?? "", first ?? ""]);
        expect(await history.diff(second ?? "")).toEqual([{ scope: "root", path: "hello.txt", status: "modified" }]);
    } finally {
        delete process.env["GIT_COMMITTER_DATE"];
    }
});

test("a burst of a person's writes is one checkpoint", async () => {
    const { work, history } = await historyOf();
    await write(work, { "a.txt": "a\n" });
    jest.useFakeTimers();
    try {
        history.notifyUserWrite();
        history.notifyUserWrite();
        await advanceTimersByTimeAsync(2_100);
    } finally {
        jest.useRealTimers();
    }
    // Queues behind the one the burst asked for.
    expect(await history.snapshot("interval")).toBeUndefined();
    expect((await history.list()).map(({ trigger }) => trigger)).toEqual(["user"]);
});

test("the safety sweep runs once at start and then only after a reported change, arming nothing while quiet", async () => {
    let sweeps = 0;
    const { history, scope } = await historyOf(async (args) => {
        sweeps += args.includes("write-tree") ? 1 : 0;
        return { stdout: "", stderr: "" };
    });
    await mkdir(join(scope("root"), "info"), { recursive: true });
    // A direct snapshot queues behind any sweep in flight, so what it sees counts them, and itself.
    const swept = async (): Promise<number> => {
        await history.snapshot("interval");
        return --sweeps;
    };
    let report: (() => void) | undefined;
    jest.useFakeTimers();
    try {
        history.start((changed) => {
            report = changed;
            return () => {
                report = undefined;
            };
        });
        expect(await swept()).toBe(1);
        await advanceTimersByTimeAsync(3 * 60_000);
        expect(jest.getTimerCount()).toBe(0);
        expect(await swept()).toBe(1);
        report?.();
        await advanceTimersByTimeAsync(60_000);
        expect(await swept()).toBe(2);
    } finally {
        history.stop();
        jest.useRealTimers();
    }
    expect(report).toBeUndefined();
});

// Heal is for accidents; a deletion reaps the parked git dir to /history/trash instead of resurrecting it.
test("an accidentally deleted pointer is written again; a deletion takes the parked git dir to the trash", async () => {
    const { work, historyRoot, history } = await historyOf();
    const parked = (name: string): boolean => existsSync(repoGitDir(historyRoot, name));
    const repo = (name: string): Promise<string> => newRepo(join(work, name), undefined, repoGitDir(historyRoot, name));
    const [keep, gone, emptied, lingering] = [await repo("keep"), await repo("gone"), await repo("emptied"), await repo("lingering")];
    // A tool's own state beside the git dirs is no repository's.
    await mkdir(join(historyRoot, "gits", ".turbo", "cache"), { recursive: true });

    await rm(join(keep, ".git"));
    await rm(gone, { recursive: true, force: true });
    // Its tracked files and pointer are gone; only an ignored remnant keeps the folder.
    await write(emptied, { "readme.md": undefined, ".git": undefined, "node_modules/x": "x" });
    // Its pointer survives: a big clone can look like this for a moment, so it is held one grace first.
    await write(lingering, { "readme.md": undefined, "node_modules/x": "x" });

    await history.snapshot("interval");
    expect(await readFile(join(keep, ".git"), "utf8")).toContain(repoGitDir(historyRoot, "keep"));
    expect(["keep", "gone", "emptied", "lingering"].filter(parked)).toEqual(["keep", "lingering"]);

    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    await history.snapshot("interval");
    expect(parked("lingering")).toBe(false);
    expect(existsSync(join(lingering, ".git"))).toBe(false);
    expect(existsSync(join(historyRoot, "gits", ".turbo", "cache"))).toBe(true);
    // Recoverable, never erased.
    expect((await readdir(join(historyRoot, "trash"))).map((entry) => entry.split("-")[0]).toSorted()).toEqual(["emptied", "gone", "lingering"]);
});

test("a checkout with nothing to stage costs one git process, and every kind of change is still taken", async () => {
    const { work, history } = await historyOf();
    await write(work, { "hello.txt": "one\n", "gone.txt": "here\n", "bin/run.sh": "#!/bin/sh\n" });
    const first = await history.snapshot("user");
    const sweep = () => askedBy(() => history.snapshot("interval"));
    expect(await sweep()).toEqual(["ls-files"]);
    // Written again as it was: nothing for a snapshot to hold.
    await write(work, { "hello.txt": "one\n" });
    expect(await history.snapshot("interval")).toBeUndefined();

    const changes: readonly (readonly [() => Promise<unknown>, object])[] = [
        [() => write(work, { "hello.txt": "two\n" }), { path: "hello.txt", status: "modified" }],
        [() => write(work, { "new.txt": "new\n" }), { path: "new.txt", status: "added" }],
        [() => write(work, { "gone.txt": undefined }), { path: "gone.txt", status: "deleted" }],
        [() => chmod(join(work, "bin", "run.sh"), 0o755), { path: "bin/run.sh", status: "modified" }],
    ];
    for (const [change, expected] of changes) {
        await change();
        expect(await history.diff((await history.snapshot("turn")) ?? "")).toEqual([expect.objectContaining(expected)]);
        expect(await sweep()).toEqual(["ls-files"]);
    }

    // A restore writes the index itself; what it left is taken, and the sweep after it finds nothing.
    await history.restore(first ?? "");
    expect((await history.list())[0]?.trigger).toBe("restore");
    expect(await sweep()).toEqual(["ls-files"]);
});

test("an index or a head moved by another process is not taken for the last snapshot's", async () => {
    const { work, history, scope } = await historyOf();
    await write(work, { "hello.txt": "one\n" });
    await history.snapshot("turn");
    await write(work, { "hello.txt": "two\n" });
    await history.snapshot("turn");
    const inScope = (...args: string[]) => sh(work, "--git-dir", scope("root"), "--work-tree", work, ...args);
    const recorded = () => inScope("show", "refs/snapshots/head:hello.txt");

    // The head put back to the first snapshot: nothing to stage, and yet the newest snapshot no longer holds the file.
    await inScope("update-ref", "refs/snapshots/head", "refs/snapshots/head~1");
    expect(await recorded()).toBe("one");
    await history.snapshot("interval");
    expect(await recorded()).toBe("two");

    // The index staged with a change by someone else: again nothing left to stage, and a tree no snapshot has.
    await write(work, { "hello.txt": "three\n" });
    process.env["GIT_INDEX_FILE"] = join(scope("root"), "snapshot.index");
    try {
        await inScope("add", "-A");
    } finally {
        delete process.env["GIT_INDEX_FILE"];
    }
    await history.snapshot("interval");
    expect(await recorded()).toBe("three");
});

// netd counts what git would see change, and git ignores what the project's own exclude file names; a snapshot does not.
test("a sweep skips a checkout whose change count stands still, but takes what only the project's own exclude file hides within ten minutes", async () => {
    const { work, history, recorded } = await historyOf();
    const project = await newRepo(join(work, "app"));
    const exclude = (rows: string) => write(project, { ".git/info/exclude": rows });
    let generation = 1;
    useCheckoutFeed({ generation: async () => generation });
    const start = Date.now();
    const clock = jest.spyOn(Date, "now");
    const sweepAt = (minutes: number): Promise<string[]> => {
        clock.mockReturnValue(start + minutes * 60_000);
        return askedBy(() => history.snapshot("interval"));
    };
    await sweepAt(0);
    // The dependency dirs the daemon writes there itself are left out of the scope as well: the count stands for good.
    await exclude("# a note\nnode_modules/\n/.venv\n");
    expect(await sweepAt(60)).toEqual([]);
    generation = 2;
    expect(await sweepAt(60)).toContain("ls-files");

    await exclude("node_modules/\nnotes/\n");
    await write(project, { "notes/mine.md": "kept out of git\n" });
    expect(await sweepAt(65)).toEqual([]);
    expect(await sweepAt(71)).toContain("commit-tree");
    expect(await recorded("app")).toContain("notes/mine.md");
});

test("checkpoints of one conversation checkout asked for together queue, and a later one follows them", async () => {
    const [checkout, historyRoot] = [await tempDir(), await tempDir()];
    await write(checkout, { "a.txt": "one\n" });
    // SAFETY: the slice reads these three of the core it is handed, and the history root alone of the config.
    const { history } = historySlice.build({ config: { historyRoot }, workspace: workspacePaths(await tempDir()), logger: silentLogger } as never);
    await Promise.all([history.checkpointIn(checkout, "conv", "first"), history.checkpointIn(checkout, "conv", "beside it")]);
    await write(checkout, { "a.txt": "two\n" });
    await history.checkpointIn(checkout, "conv", "second");
    const scope = join(historyRoot, "checkout-history", "conv", encodeURIComponent(checkout), "scopes", "root.git");
    expect((await sh(checkout, "--git-dir", scope, "log", "--format=%b", "refs/snapshots/head")).split("\n").filter((line) => line !== "")).toEqual(["second", "first"]);
});
