import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offloadRef, type RunnerCommand, type RunnerCommandFrame } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { gunzipSync } from "node:zlib";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { COMMAND_UNFOLLOWED_MS } from "./offload/held-commands.js";
import { createTreePool, treeSlotPath } from "./offload/offload-trees.js";
import { createRunnerCommands } from "./runner-command.js";

// One offloaded line on a runner, against real git: the parent's snapshot fetched into the runner's own tree, the line's
// output streamed back, and its end carrying what it changed and what it exported. The git door is a local path here,
// which a runner's fetch reads the same way as the parent's smart-HTTP door.

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A parent repo with one committed file, an uncommitted edit and an untracked file, snapshotted under an offload ref the
// way offload-run does it.
const parent = (): { readonly root: string; readonly ref: string } => {
    const root = mkdtempSync(join(tmpdir(), "offload-parent-"));
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    writeFileSync(join(root, "a.txt"), "committed\n");
    writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "one");
    writeFileSync(join(root, "a.txt"), "edited, not committed\n");
    writeFileSync(join(root, "new.txt"), "untracked\n");
    writeFileSync(join(root, "ignored.txt"), "never travels\n");
    const index = join(mkdtempSync(join(tmpdir(), "offload-index-")), "index");
    const env = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync("git", ["read-tree", "HEAD"], { cwd: root, env });
    execFileSync("git", ["add", "-A"], { cwd: root, env });
    const tree = execFileSync("git", ["write-tree"], { cwd: root, env, encoding: "utf8" }).trim();
    const commit = git(root, "commit-tree", tree, "-p", "HEAD", "-m", "snapshot");
    const ref = offloadRef("run-00000001");
    git(root, "update-ref", ref, commit);
    return { root, ref };
};

const commands = (root: string, trees = 1, unfollowedMs = COMMAND_UNFOLLOWED_MS) => {
    const offloadRoot = mkdtempSync(join(tmpdir(), "offload-runner-"));
    return {
        offloadRoot,
        runner: createRunnerCommands({
            gitUrl: () => root,
            gitEnv: process.env,
            queue: async (line) => line,
            trees: createTreePool(offloadRoot, trees),
            unfollowedMs,
        }),
    };
};

// The output files the frames carried, put back together the way offload-run does it: each piece one gzip member.
const delivered = (frames: readonly RunnerCommandFrame[]): Record<string, { bytes: Buffer; mode?: number; sha256?: string; same?: true }> => {
    const files: ReturnType<typeof delivered> = {};
    for (const frame of frames) {
        if (frame.kind === "file") {
            const file = (files[frame.path] ??= { bytes: Buffer.alloc(0) });
            file.bytes = Buffer.concat([file.bytes, ...(frame.data === undefined ? [] : [gunzipSync(Buffer.from(frame.data, "base64"))])]);
            Object.assign(file, frame.end === undefined ? {} : { mode: frame.end.mode, sha256: frame.end.sha256 }, frame.same === true ? { same: true } : {});
        }
    }
    return files;
};

const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

const input = (ref: string, command: string, extra: Partial<RunnerCommand> = {}): RunnerCommand => ({
    runId: "run-00000001",
    repo: "app",
    ref,
    cwd: "",
    command,
    env: {},
    exports: [],
    outputs: [],
    have: {},
    label: "bun-test",
    ...extra,
});

const all = async (frames: AsyncGenerator<RunnerCommandFrame>): Promise<RunnerCommandFrame[]> => {
    const seen: RunnerCommandFrame[] = [];
    for await (const frame of frames) {
        seen.push(frame);
    }
    return seen;
};

const exitOf = (frames: readonly RunnerCommandFrame[]) => {
    const exit = frames.at(-1);
    if (exit?.kind !== "exit") {
        throw new Error("the last frame is not the exit");
    }
    return exit;
};

const stdoutOf = (frames: readonly RunnerCommandFrame[]): string => frames.flatMap((frame) => (frame.kind === "output" && frame.stream === "stdout" ? [frame.text] : [])).join("");

const isRunning = (frame: RunnerCommandFrame): boolean => frame.kind === "status" && frame.text.startsWith("running");

// A line that leaves a process of its own behind it, each sleeping a duration no other suite's does, since `ps` sees the
// whole machine; `alive` is what is left of them.
const sleeping = () => {
    const sleeper = `sleep ${String(7_000 + Math.random() * 1_000)}`;
    const alive = (): string[] => execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").filter((line) => line === sleeper);
    return { line: `(${sleeper} &); ${sleeper}`, alive };
};

describe("an offloaded line", () => {
    test("runs on the parent's tree as it stood, uncommitted and untracked work included and ignored files left behind", async () => {
        const { root, ref } = parent();
        const frames = await all(commands(root).runner.run(input(ref, "cat a.txt new.txt; test -e ignored.txt && echo leaked || echo clean")));
        expect(stdoutOf(frames)).toBe("edited, not committed\nuntracked\nclean\n");
        expect(exitOf(frames)).toMatchObject({ kind: "exit", code: 0, files: {} });
        expect(exitOf(frames).patchBase64).toBeUndefined();
    });

    test("hands back its exit, every file it changed as a patch, and the files it wrote to the variables asked for", async () => {
        const { root, ref } = parent();
        const line = 'echo fixed > a.txt; echo made > made.txt; echo \'{"failures":[]}\' > "$REPORT"; echo oops >&2; exit 3';
        const frames = await all(commands(root).runner.run(input(ref, line, { exports: ["REPORT"] })));
        const exit = exitOf(frames);
        expect(exit.code).toBe(3);
        expect(frames).toContainEqual({ kind: "output", stream: "stderr", text: "oops\n" });
        expect(Buffer.from(exit.files["REPORT"] ?? "", "base64").toString()).toBe('{"failures":[]}\n');
        // The patch applies on the parent's own tree and brings both edits back.
        const patch = join(mkdtempSync(join(tmpdir(), "offload-patch-")), "p.diff");
        writeFileSync(patch, Buffer.from(exit.patchBase64 ?? "", "base64"));
        git(root, "apply", patch);
        expect([readFileSync(join(root, "a.txt"), "utf8"), readFileSync(join(root, "made.txt"), "utf8")]).toEqual(["fixed\n", "made\n"]);
    });

    // The patch is read through a copy of the tree's own index, which the line is free to leave in any state: it is the patch
    // an index read from HEAD alone gives, made here over the same tree once the run is done.
    const edits = "echo fixed > a.txt; rm .gitignore; mkdir deep; echo new > deep/new.txt; mv new.txt moved.txt; chmod +x moved.txt";
    test.each<[string, string]>([
        ["staged by it in part", "git add a.txt deep; echo again > a.txt"],
        ["left unmerged by a stash pop", "git stash -q; echo other > a.txt; git -c user.name=t -c user.email=t@t commit -qam other; ! git stash pop"],
        ["at HEAD, told to take a file it edited as unchanged", "git update-index --assume-unchanged a.txt"],
        ["at HEAD, told to skip a file it edited", "git update-index --skip-worktree a.txt"],
        ["told to skip a file it staged and then edited", "git add a.txt; git update-index --skip-worktree .gitignore; git update-index --skip-worktree a.txt; echo again > a.txt"],
        ["that is no index", "echo junk > .git/index"],
        ["that is gone", "rm .git/index"],
    ])("hands back the same patch from an index %s", async (_, leaves) => {
        const { root, ref } = parent();
        const { runner, offloadRoot } = commands(root);
        const exit = exitOf(await all(runner.run(input(ref, `${edits}; ${leaves}`))));
        const cwd = treeSlotPath(offloadRoot, "app", 0);
        const env = { ...process.env, GIT_INDEX_FILE: join(mkdtempSync(join(tmpdir(), "offload-index-")), "index") };
        const [, , patch] = [["read-tree", "HEAD"], ["add", "-A"], ["diff", "--cached", "--binary", "HEAD"]].map((args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }));
        expect(exit).toMatchObject({ code: 0, ran: true });
        expect(Buffer.from(exit.patchBase64 ?? "", "base64").toString()).toBe(patch!);
        expect(patch).toContain("moved.txt");
    });

    // One second for the file, the index and the edit, as a quick line leaves them; `trustctime` is what no test can set back.
    test("hands back an edit of the same size made in the second its index was written", async () => {
        const { root, ref } = parent();
        const at = "touch -d @1700000000";
        const line = `git config core.trustctime false; ${at} a.txt; git update-index --refresh; echo 'EDITED, not committed' > a.txt; ${at} a.txt .git/index`;
        const exit = exitOf(await all(commands(root).runner.run(input(ref, line))));
        expect(Buffer.from(exit.patchBase64 ?? "", "base64").toString()).toContain("+EDITED, not committed");
    });

    test("keeps what git ignores in its tree between runs, and cleans what a run left untracked", async () => {
        const { root, ref } = parent();
        const { runner } = commands(root);
        await all(runner.run(input(ref, "echo warm > cache.txt; echo stray > stray.txt; echo cache.txt >> .git/info/exclude")));
        expect(stdoutOf(await all(runner.run(input(ref, "cat cache.txt; test -e stray.txt && echo stray-kept || echo stray-cleaned"))))).toBe("warm\nstray-cleaned\n");
    });

    // Its one stream used to give the tree back as it went, with the line still running in it, past its timeout and out of
    // reach of a cancel (2026-12-13, omen-runner).
    test("whose only stream goes before its exit, from a parent that cannot pick it back up, stops with everything it started and gives its tree back", async () => {
        const { root, ref } = parent();
        const { runner } = commands(root);
        const { line, alive } = sleeping();
        for await (const frame of runner.run(input(ref, line, { runId: "run-0000000e" }))) {
            if (isRunning(frame)) {
                break;
            }
        }
        await waitFor(() => expect(alive()).toEqual([]), SETTLES);
        // The pool's one tree comes back once what the line left is read: the next line runs in it.
        expect(exitOf(await all(runner.run(input(ref, "echo next", { runId: "run-0000000f" })))).code).toBe(0);
    });

    // The caller of offload-run gone (a second Ctrl-C, its turn interrupted), the parent stops the run and lets its stream
    // go, so the ack its exit waits for never comes: it held its tree for the whole fifteen-minute wait for a parent, and
    // every other line of the repo queued behind it.
    test("stopped by its parent, gives its tree back as it ends with no ack: at once when nobody follows it, at the exit when someone still reads it", async () => {
        const { root, ref } = parent();
        const { runner } = commands(root);
        const { line, alive } = sleeping();
        for await (const frame of runner.run({ ...input(ref, line, { runId: "run-00000011" }), reattach: true })) {
            if (isRunning(frame)) {
                break;
            }
        }
        runner.cancel("run-00000011");
        await waitFor(() => expect(runner.attach({ runId: "run-00000011", after: 0 })).toBeUndefined(), SETTLES);

        const followed: RunnerCommandFrame[] = [];
        for await (const frame of runner.run({ ...input(ref, line, { runId: "run-00000012" }), reattach: true })) {
            followed.push(frame);
            if (isRunning(frame)) {
                runner.cancel("run-00000012");
            }
        }
        expect(exitOf(followed).failure).toBe("stopped: cancelled");
        await waitFor(() => expect(runner.attach({ runId: "run-00000012", after: 0 })).toBeUndefined(), SETTLES);
        expect(alive()).toEqual([]);
    });

    // It holds the line's output pipe open, so the run waited for it to end, however long, with its tree.
    test("stopped with a process that left its session still running, ends all the same", async () => {
        const { root, ref } = parent();
        const { runner } = commands(root);
        let escaped = 0;
        const frames: RunnerCommandFrame[] = [];
        for await (const frame of runner.run(input(ref, "setsid bash -c 'echo $$; exec sleep 7000' & wait"))) {
            frames.push(frame);
            if (frame.kind === "output") {
                escaped = Number(frame.text);
                runner.cancel("run-00000001");
            }
        }
        expect(exitOf(frames).failure).toBe("stopped: cancelled");
        process.kill(escaped, "SIGKILL");
    });

    // oRPC's server can return a stream it never iterates (its request already aborted, a send on a closed socket): the
    // run had no follower to leave, so nothing started the wait for one, and it was held until the runner restarted.
    test("whose stream is never read is stopped and let go once nobody has followed it for the wait", async () => {
        const { root, ref } = parent();
        const { runner } = commands(root, 1, 500);
        const { line, alive } = sleeping();
        void runner.run({ ...input(ref, line, { runId: "run-00000013" }), reattach: true });
        await waitFor(() => expect(runner.attach({ runId: "run-00000013", after: 0 })).toBeUndefined(), SETTLES);
        expect(alive()).toEqual([]);
        expect(exitOf(await all(runner.run(input(ref, "echo next", { runId: "run-00000014" })))).code).toBe(0);
    });

    test("says why when the snapshot cannot be fetched, and runs nothing", async () => {
        const exit = exitOf(await all(commands(parent().root).runner.run(input(offloadRef("run-missing0"), "echo ran"))));
        expect(exit).toMatchObject({ code: 1, ran: false, failure: expect.stringContaining("run-missing0") });
    });

    test("hands back the outputs it was asked for whole before its exit, ignored ones and a directory's files included, and says one the caller already holds", async () => {
        const { root, ref } = parent();
        const big = "x".repeat(3 * 1024 * 1024 + 17);
        const line = `mkdir -p frames && head -c ${String(big.length)} /dev/zero | tr '\\0' x > ignored.txt && chmod 755 ignored.txt && echo one > frames/a.png && echo same > frames/b.png && echo changed > c.bin`;
        const frames = await all(
            commands(root).runner.run(
                input(ref, line, { outputs: ["ignored.txt", "frames", "c.bin", "never-made.bin"], have: { "frames/b.png": sha256("same\n"), "c.bin": sha256("stale\n") } }),
            ),
        );
        const { "ignored.txt": ignored, ...rest } = delivered(frames);
        expect(sha256(ignored?.bytes.toString() ?? "")).toBe(sha256(big));
        expect(ignored).toMatchObject({ mode: 0o755, sha256: sha256(big) });
        expect(rest).toMatchObject({ "frames/a.png": { bytes: Buffer.from("one\n") }, "frames/b.png": { bytes: Buffer.alloc(0), same: true }, "c.bin": { bytes: Buffer.from("changed\n") } });
        expect(exitOf(frames)).toMatchObject({ code: 0, missing: ["never-made.bin"] });
    });

    test("runs two lines of one repo at once in trees of their own, and the second waits when the pool is full", async () => {
        const { root, ref } = parent();
        const both = (trees: number) => {
            const { runner, offloadRoot } = commands(root, trees);
            const runs = ["run-0000000a", "run-0000000b"].map((runId) => all(runner.run(input(ref, "pwd", { runId }))));
            return { runs: Promise.all(runs), tree: (slot: number): string => `${treeSlotPath(offloadRoot, "app", slot)}\n` };
        };
        const two = both(2);
        expect((await two.runs).map(stdoutOf).toSorted()).toEqual([two.tree(0), two.tree(1)]);
        const one = both(1);
        expect((await one.runs).map(stdoutOf)).toEqual([one.tree(0), one.tree(0)]);
    });
});
