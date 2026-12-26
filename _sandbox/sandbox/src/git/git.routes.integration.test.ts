import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { createApp } from "../app.js";
import type { Remover } from "../conversations/registry/agents-store.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { fakeHistory, tempWorkspace } from "../harness/route-fakes.testing.js";
import { services } from "../harness/route-services.testing.js";
import { markCheckRunning } from "../workspace/deps/checks-in-flight.js";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";
import type { GitSlice } from "./git-slice.js";
import { tempDir, write } from "./git.testing.js";

// The git routes, driven over the daemon's HTTP surface exactly as the browser drives them, over a scripted git.

type Git = Partial<GitSlice["git"]>;

// The client, and what its calls checkpointed and wrote, in order, beside whatever the scripted git pushes there.
const served = (names: string[], git: (calls: string[], root: string) => Git, over: Parameters<typeof services>[0] = {}) => {
    const workspace = tempWorkspace(names.map((name) => ({ name })));
    const calls: string[] = [];
    const history = fakeHistory({
        snapshot: async (_trigger, label) => {
            calls.push(`checkpoint ${label}`);
            return undefined;
        },
        notifyUserWrite: () => void calls.push("written"),
    });
    const client = clientFor(createApp(services({ workspace, history, git: { ...services().git, ...git(calls, workspace.root) }, ...over })));
    return { root: workspace.root, calls, git: client.git };
};

const review = (unstaged: GitChange[], staged: GitChange[] = []) => ({ branch: "main", conflicted: [], staged, unstaged, blobs: new Map() });

// An agent writes the repositories these routes read and write, so it can leave a folder link in one. Followed, it would
// carry a read or a write out of the repository, or into the control plane, which the path as spelled never names.
test("a path spelled or linked out of the repo or into the control plane is refused before anything is read or written", async () => {
    const touched: string[] = [];
    const touch = async (path: string) => void touched.push(path);
    const { root, git } = served(
        ["app"],
        () => ({
            stagedFileDiff: async (_dir, path) => ({ after: `staged ${path}` }),
            unstagedFileDiff: async (_dir, path) => {
                await touch(path);
                return {};
            },
        }),
        { files: fakeFiles({ read: (path) => touch(path).then(() => "read"), write: touch }) },
    );
    const outside = await tempDir();
    await write(outside, { key: "secret" });
    await write(root, { [`${STATE_DIR}/secrets/auth/key`]: "secret", "app/kept/notes.md": "mine" });
    await symlink(outside, join(root, "app", "out"));
    await symlink(join(root, STATE_DIR), join(root, "state"));
    await symlink("kept", join(root, "app", "inside"));
    for (const [repo, path, code] of [
        ["app", "../../etc/passwd", "BAD_REQUEST"],
        ["app", "out/key", "BAD_REQUEST"],
        ["root", "state/secrets/auth/key", "NOT_FOUND"],
        ["root", ".intentic/secrets/auth/codex/auth.json", "NOT_FOUND"],
        ["root", ".intentic/identity/owner.json", "NOT_FOUND"],
    ] as const) {
        const refused = [git.readFile({ repo, path }), git.writeFile({ repo, path, content: "x" }), git.fileDiff({ repo, path, side: "unstaged" })];
        expect([path, ...(await Promise.all(refused.map(errorCode)))]).toEqual([path, code, code, code]);
    }
    expect(touched).toEqual([]);
    // A link that stays inside the repo still reads, and a link at the name itself is a diff of its own text.
    expect(await git.readFile({ repo: "app", path: "inside/notes.md" })).toEqual({ path: "inside/notes.md", content: "read" });
    expect(await git.fileDiff({ repo: "app", path: "out", side: "unstaged" })).toEqual({});
    expect(touched).toEqual([join(root, "app", "inside", "notes.md"), "out"]);

    // Read ahead with others, a refused path is an entry without a diff, and never reaches git.
    const asked: (string | undefined)[] = [];
    const ahead = served(["app"], () => ({
        fileDiffs: async (_dir, asks) => {
            asked.push(...asks.map((ask) => ask?.path));
            return { diffs: asks.map((ask) => (ask === undefined ? {} : { diff: { after: ask.path } })) };
        },
    }));
    const files = ["../../etc/passwd", "kept.md"].map((path) => ({ path, side: "unstaged" as const }));
    expect(await ahead.git.fileDiffs({ repo: "app", files })).toEqual({ diffs: [{}, { diff: { after: "kept.md" } }] });
    expect(asked).toEqual([undefined, "kept.md"]);

    // capabilities.json is control plane but git-tracked: its diff is review, reading or writing it is not.
    const tracked = { repo: "root", path: ".intentic/config/capabilities.json" };
    expect(await git.fileDiff({ ...tracked, side: "staged" })).toEqual({ after: `staged ${tracked.path}` });
    expect(await errorCode(git.readFile(tracked))).toBe("NOT_FOUND");
    expect(await errorCode(git.writeFile({ ...tracked, content: "{}" }))).toBe("NOT_FOUND");
});

test("the review lists what changed in every repo, leaves clean ones out, and says why one could not be read, as its history does", async () => {
    const { git } = served(["app", "shop"], (_calls, at) => {
        const unread = (dir: string) => {
            if (dir === join(at, "shop")) {
                throw Object.assign(new Error("Command failed: git status"), { stderr: "fatal: not a git repository: /history/gits/shop\n" });
            }
        };
        return {
            changedFiles: async (dir) => {
                unread(dir);
                return review(dir === at ? [{ path: "notes.md", status: "added" }] : []);
            },
            commitLog: async (dir) => {
                unread(dir);
                return { commits: [], hasMore: false };
            },
        };
    });
    const error = "fatal: not a git repository: /history/gits/shop";
    expect(await git.changes()).toEqual({
        repos: [
            { repo: "root", branch: "main", conflicted: [], staged: [], unstaged: [{ path: "notes.md", status: "added" }], remote: { ahead: 0, behind: 0 } },
            { repo: "shop", conflicted: [], staged: [], unstaged: [], error },
        ],
    });
    await expect(git.log({ repo: "shop" })).rejects.toMatchObject({ code: "CONFLICT", message: error });
    expect(await errorCode(git.log({ repo: "nope" }))).toBe("NOT_FOUND");
});

// The daemon's own check builds the project, emptying an output dir the repo may track and writing it back file by
// file. A scan landing in that window read those tracked files as deleted, and a stage by scope took the deletion.
test("a repo's build outputs leave the review, and what a scope stages, while the daemon's check builds it", async () => {
    const open = () =>
        served(["ext"], (calls, at) => ({
            changedFiles: async (dir) =>
                review(dir === at ? [] : [{ path: "dist/bin/tool", status: "deleted" }, { path: "src/tool.ts", status: "modified" }]),
            stagePaths: async (_dir, paths) => void calls.push(...paths),
        }));
    const shown = async ({ git }: ReturnType<typeof open>) => (await git.changes()).repos.flatMap(({ unstaged }) => unstaged.map(({ path }) => path));
    const during = open();
    const checkDone = markCheckRunning("ext");
    try {
        expect(await shown(during)).toEqual(["src/tool.ts"]);
        await during.git.stage({ repo: "ext", scope: { side: "unstaged", origin: "yours" } });
        expect(during.calls).toEqual(["src/tool.ts"]);
    } finally {
        checkDone();
    }
    expect(await shown(open())).toEqual(["dist/bin/tool", "src/tool.ts"]);
});

// Every verb git itself could not walk back takes a restore point first, and says it wrote once it did.
test("a verb that moves the tree checkpoints first and records the write; one that only moves the index does neither", async () => {
    let halted: "rebase" | undefined = "rebase";
    const removers: Remover[] = [];
    const { git, calls } = served(
        [],
        (seen) => {
            const act = (name: string) => async () => void seen.push(name);
            const ok = (name: string) => async () => {
                seen.push(name);
                return { ok: true as const };
            };
            return {
                operationInProgress: async () => halted,
                abortOperation: async () => {
                    seen.push("abort");
                    halted = undefined;
                },
                undoLastAction: async () => ({ ok: false as const, reason: "stale" }),
                resetTo: act("reset"),
                stashDrop: act("drop"),
                stashApply: ok("pop"),
                pullRemote: ok("pull"),
                discardPaths: act("discard"),
            };
        },
        { agents: { ...services().agents, noteRemover: (remover) => void removers.push(remover) } },
    );
    const did = async (run: Promise<unknown>) => {
        calls.length = 0;
        const answer = await run;
        return [answer, ...calls];
    };
    const repo = "root";
    const ok = { ok: true };
    expect(await did(git.stage({ repo, paths: ["a.ts"] }))).toEqual([ok]);
    expect(await did(git.unstage({ repo, paths: ["a.ts"] }))).toEqual([ok]);
    expect(await did(git.abort({ repo }))).toEqual([ok, "checkpoint before aborting rebase in root", "abort", "written"]);
    // A second abort is an answer, not a fault.
    expect(await did(git.abort({ repo }))).toEqual([{ ok: false, reason: "nothing in progress" }]);
    expect(await did(git.undo({ repo, previousSha: "bbbbbbb" }))).toEqual([{ ok: false, reason: "stale" }, "checkpoint before undo in root"]);
    expect(await did(git.reset({ repo, sha: "abcdef1", mode: "hard" }))).toEqual([ok, "checkpoint before reset --hard", "reset", "written"]);
    expect(await did(git.stashApply({ repo, ref: "stash@{0}", pop: true }))).toEqual([ok, "checkpoint before stash pop in root", "pop", "written"]);
    expect(await did(git.stashDrop({ repo, ref: "stash@{0}" }))).toEqual([ok, "checkpoint before dropping stash@{0} in root", "drop"]);
    expect(await did(git.pull({ repo }))).toEqual([ok, "checkpoint before pull", "pull", "written"]);
    // Twice: outside the repo lock, where waiting on a snapshot in progress holds nothing up, then under it.
    expect(await did(git.discard({ repo }))).toEqual([ok, "checkpoint before discard in root", "checkpoint before discard in root", "discard", "written"]);
    expect(removers).toEqual([{ kind: "person" }]);
});

test("a discard waiting on its restore point reads as discarding, keeps the repo free, and a second press joins it", async () => {
    const hashing = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const { git, calls } = served([], (seen) => ({ discardPaths: async (_dir, paths) => void seen.push(...(paths ?? [])) }), {
        // The first restore point queues behind a snapshot hashing thousands of files.
        history: fakeHistory({
            snapshot: async () => {
                reached.resolve();
                await hashing.promise;
                return undefined;
            },
        }),
    });
    const presses = [git.discard({ repo: "root", paths: ["old-web/"] })];
    await reached.promise;
    presses.push(git.discard({ repo: "root", paths: ["old-web/"] }));
    expect((await git.changes()).discarding).toEqual(["root"]);
    // The repo lock is free meanwhile: a stage (a land or a turn's start alike) is not queued behind the wait.
    expect(await git.stage({ repo: "root", paths: ["a.ts"] })).toEqual({ ok: true });
    hashing.resolve();
    expect(await Promise.all(presses)).toEqual([{ ok: true }, { ok: true }]);
    expect(calls).toEqual(["old-web/"]);
    expect((await git.changes()).discarding).toBeUndefined();
});

// 1500 unstaged files exceeds both what a review ships and what a request may name.
test("a commit takes the index as it is, or stages the whole repo, the paths named, or a side past anything a request could name first", async () => {
    const many = Array.from({ length: 1500 }, (_, index): GitChange => ({ path: `src/f${index}.ts`, status: "modified" }));
    const { git, calls } = served(["app"], (seen) => ({
        changedFiles: async () => review(many),
        stageAll: async () => void seen.push("stage all"),
        stagePaths: async (_dir, paths) => void seen.push(`stage ${paths.length}`),
        commitIndex: async (_dir, message) => {
            seen.push(message);
            return true;
        },
    }));
    const commit = (message: string, stage?: Parameters<typeof git.commit>[0]["stage"]) => git.commit({ repo: "app", message, ...(stage === undefined ? {} : { stage }) });
    await commit("m1");
    await commit("m2", {});
    await commit("m3", { paths: ["a.ts", "b.ts"] });
    await commit("m4", { scope: { side: "unstaged" } });
    expect(calls).toEqual(["m1", "stage all", "m2", "stage 2", "m3", "stage 1500", "m4"]);
    expect(await errorCode(git.stage({ repo: "app", paths: many.map(({ path }) => path) }))).toBe("BAD_REQUEST");
    expect(await errorCode(git.stage({ repo: "app", paths: ["a.ts"], scope: { side: "unstaged" } }))).toBe("BAD_REQUEST");
});

test("a commit answers with what is left in its repo and whose it is", async () => {
    const remote = { remote: "origin", branch: "main", upstream: "origin/main", ahead: 1, behind: 0 };
    const { git } = served(["app"], () => ({ commitIndex: async () => true, changedFiles: async () => review([{ path: "notes.md", status: "added" }]), remoteState: async () => remote }), {
        agentOrigins: {
            // `gone.md` landed earlier and no longer shows, so nobody is named for it.
            forRepo: async () => ({ "notes.md": ["a1"], "gone.md": ["a2"] }),
            identify: (ids) => Object.fromEntries([...ids].map((id) => [id, { title: "Write notes", provider: "claude" }])),
            metrics: () => ({}),
        },
    });
    expect(await git.commit({ repo: "app", message: "m1" })).toEqual({
        committed: true,
        changes: { repo: "app", branch: "main", conflicted: [], staged: [], unstaged: [{ path: "notes.md", status: "added" }], remote, origins: { "notes.md": ["a1"] } },
        originAgents: { a1: { title: "Write notes", provider: "claude" } },
    });
});

// A terminal can commit straight past any UI gate, so the race is prevented on the per-repo chain `land` uses.
test("commits to one repo queue, on the lock a land takes, while another repo's goes ahead; each is on the review while it runs", async () => {
    const chains = new Map<string, Promise<unknown>>();
    const withRepoLock = <T>(repo: string, task: () => Promise<T>): Promise<T> => {
        const next = (chains.get(repo) ?? Promise.resolve()).then(task, task);
        chains.set(repo, next.catch(() => undefined));
        return next;
    };
    const held = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const { git, calls } = served(
        ["app"],
        (seen) => ({
            commitIndex: async (_dir, message) => {
                seen.push(`enter ${message}`);
                if (message === "first") {
                    entered.resolve();
                    await held.promise;
                }
                seen.push(`exit ${message}`);
                return true;
            },
        }),
        { agentWorktrees: { ...services().agentWorktrees, withRepoLock } },
    );
    const first = git.commit({ repo: "app", message: "first" });
    await entered.promise;
    const second = git.commit({ repo: "app", message: "second" });
    await git.commit({ repo: "root", message: "other" });
    expect((await git.changes()).committing).toEqual(["app"]);
    held.resolve();
    await Promise.all([first, second]);
    expect(calls).toEqual(["enter first", "enter other", "exit other", "exit first", "enter second", "exit second"]);
    // Undefined, not an empty list: absence is the signal the panel re-arms on.
    expect((await git.changes()).committing).toBeUndefined();
});
