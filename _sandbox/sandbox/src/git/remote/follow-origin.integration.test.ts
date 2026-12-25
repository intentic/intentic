import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { commit, newRepo, published, pushTheirs, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { createOriginFollow, type OriginFollowDeps, type RepoFollow } from "./follow-origin.js";
import { fetchTracked, followTracked } from "./follow-upstream.js";

const AUTHOR = { name: "intentic", email: "agent@intentic.dev" };
const head = (dir: string): Promise<string> => sh(dir, "rev-parse", "HEAD");
const show = async (dir: string, path: string): Promise<string> => await Bun.file(join(dir, path)).text();

// Fetch and integrate, as one round does for one repo, with nothing guarding it.
const follow = async (dir: string, beforeMove: () => Promise<void> = async () => {}) => {
    expect(await fetchTracked(dir, "origin")).toEqual({ ok: true });
    return followTracked(dir, { branch: "main", upstream: "origin/main", remote: "origin" }, { author: AUTHOR, beforeMove });
};

describe("one repo brought up to its upstream", () => {
    test("a branch with nothing of its own fast-forwards", async () => {
        const { clone, theirs } = await published();
        const pushed = await pushTheirs(theirs, { "readme.md": "theirs\n" });
        expect(await follow(clone)).toEqual({ status: "fast-forwarded", commits: 1, head: pushed });
        expect([await head(clone), await show(clone, "readme.md")]).toEqual([pushed, "theirs\n"]);
    });

    test("unpushed commits are merged, keeping every local commit's sha so worktrees cut from them stay valid, and an edit elsewhere rides along", async () => {
        const { clone, theirs } = await published();
        const local = await commit(clone, { "mine.txt": "mine\n" });
        const pushed = await pushTheirs(theirs, { "theirs.txt": "theirs\n" });
        await write(clone, { "readme.md": "still editing\n" });
        expect(await follow(clone)).toMatchObject({ status: "merged", commits: 1, ahead: 1 });
        expect(await sh(clone, "log", "-1", "--format=%P|%s|%an <%ae>")).toBe(`${local} ${pushed}|Merge remote-tracking branch 'origin/main'|intentic <agent@intentic.dev>`);
        expect(await show(clone, "theirs.txt")).toBe("theirs\n");
        expect(await sh(clone, "status", "--porcelain")).toBe("M readme.md");
    });

    test("both sides changing the same lines is reported by path and leaves the checkout exactly as it was", async () => {
        const { clone, theirs } = await published();
        const local = await commit(clone, { "żółw.txt": "mine\n" });
        await pushTheirs(theirs, { "żółw.txt": "theirs\n" });
        let checkpoints = 0;
        const outcome = await follow(clone, async () => void (checkpoints += 1));
        expect(outcome).toEqual({ status: "conflicted", commits: 1, ahead: 1, paths: ["żółw.txt"] });
        expect([await head(clone), await sh(clone, "status", "--porcelain")]).toEqual([local, ""]);
        await expect(sh(clone, "rev-parse", "--verify", "-q", "MERGE_HEAD")).rejects.toThrow();
        // Nothing moved, so nothing was checkpointed for it.
        expect(checkpoints).toBe(0);
    });

    test.each([
        ["an uncommitted edit", "readme.md"],
        ["an untracked file", "new.txt"],
    ])("%s the move would overwrite refuses the move and survives untouched", async (_what, path) => {
        const { clone, theirs } = await published();
        await pushTheirs(theirs, { [path]: "theirs\n" });
        const before = await head(clone);
        await write(clone, { [path]: "half-written\n" });
        expect(await follow(clone)).toMatchObject({ status: "refused", commits: 1, paths: [path], reason: expect.stringContaining(path) });
        expect([await head(clone), await show(clone, path)]).toEqual([before, "half-written\n"]);
    });

    test("a HEAD that moved on between building the merge and moving onto it refuses, dropping nobody's commit", async () => {
        const { clone, theirs } = await published();
        await commit(clone, { "mine.txt": "mine\n" });
        await pushTheirs(theirs, { "readme.md": "theirs\n" });
        let late = "";
        const outcome = await follow(clone, async () => void (late = await commit(clone, { "late.txt": "landed\n" })));
        expect(outcome).toMatchObject({ status: "refused" });
        expect(await head(clone)).toBe(late);
    });
});

// A workspace holding one repo, `app`, that follows an origin another writer pushes to.
const workspace = async (overrides: Partial<OriginFollowDeps> = {}) => {
    const { origin, theirs } = await published();
    const root = await tempDir();
    const app = join(root, "app");
    await sh(root, "clone", "-q", origin, app);
    const snapshots: (string | undefined)[] = [];
    const heard: (readonly RepoFollow[])[] = [];
    let userWrites = 0;
    const deps: OriginFollowDeps = {
        workspace: { root },
        enabled: async () => true,
        mainTreeBusy: () => false,
        agentWorktrees: { withRepoLock: (_repo, task) => task(), repoBusy: () => false },
        history: {
            snapshot: async (_trigger, label) => {
                snapshots.push(label);
                return "snap";
            },
            notifyUserWrite: () => void (userWrites += 1),
        },
        logger: silentLogger,
        onRound: (round) => heard.push(round),
        ...overrides,
    };
    return { root, app, origin, theirs, follower: createOriginFollow(deps), snapshots, heard, userWrites: () => userWrites };
};

test("a round catches every tracking repo up, checkpoints before moving, and records the move as the owner's", async () => {
    const w = await workspace();
    await newRepo(join(w.root, "scratch"));
    const pushed = await pushTheirs(w.theirs, { "readme.md": "theirs\n" });
    const results = await w.follower.round();
    expect(results).toEqual([
        { repo: "app", outcome: { status: "fast-forwarded", commits: 1, head: pushed } },
        { repo: "scratch", outcome: { status: "untracked" } },
    ]);
    expect(w.snapshots).toEqual(["before following origin/main in app"]);
    expect(w.userWrites()).toBe(1);
    expect(w.heard).toEqual([results]);
});

test("switched off, a round moves nothing; under a turn working in the main tree, or with a merge open, it is left for later", async () => {
    const off = await workspace({ enabled: async () => false });
    await pushTheirs(off.theirs, { "readme.md": "theirs\n" });
    expect(await off.follower.round()).toEqual([]);

    const busy = await workspace({ mainTreeBusy: () => true });
    await pushTheirs(busy.theirs, { "readme.md": "theirs\n" });
    expect(await busy.follower.round()).toEqual([{ repo: "app", outcome: { status: "deferred", why: "main-tree-turn" } }]);
    expect(await busy.follower.catchUp("app")).toEqual({ status: "deferred", why: "main-tree-turn" });
    expect([await show(off.app, "readme.md"), await show(busy.app, "readme.md"), busy.snapshots]).toEqual(["v1\n", "v1\n", []]);

    const merging = await workspace();
    await commit(merging.app, { "readme.md": "mine\n" });
    await pushTheirs(merging.theirs, { "readme.md": "theirs\n" });
    await expect(sh(merging.app, "pull", "-q", "--no-rebase")).rejects.toThrow();
    expect(await merging.follower.round()).toEqual([{ repo: "app", outcome: { status: "deferred", why: "operation" } }]);
});

test("a push its remote refused catches its one repo up with the setting off and a land holding it, the workspace's own too", async () => {
    const w = await workspace({ enabled: async () => false, agentWorktrees: { withRepoLock: (_repo, task) => task(), repoBusy: () => true } });
    await commit(w.app, { "mine.txt": "mine\n" });
    await pushTheirs(w.theirs, { "readme.md": "theirs\n" });
    const outcome = await w.follower.catchUp("app");
    expect(outcome).toMatchObject({ status: "merged", commits: 1, ahead: 1 });
    expect([w.snapshots, w.userWrites(), w.heard]).toEqual([["before following origin/main in app"], 1, [[{ repo: "app", outcome }]]]);
    // Only the branch checked out can be brought up.
    expect(await w.follower.catchUp("app", "feature")).toEqual({ status: "deferred", why: "other-branch" });

    const { clone, theirs } = await published();
    const own = await workspace({ workspace: { root: clone } });
    await pushTheirs(theirs, { "readme.md": "theirs\n" });
    expect(await own.follower.catchUp("root")).toMatchObject({ status: "fast-forwarded", commits: 1 });
});

describe("a remote that brings nothing", () => {
    // Rounds in a row, and which of them asked the remote (F) or left it alone (-).
    const roundsOf = async (follower: ReturnType<typeof createOriginFollow>, count: number): Promise<string> => {
        let line = "";
        for (let index = 0; index < count; index += 1) {
            const [first] = await follower.round();
            line += first?.outcome.status === "deferred" && first.outcome.why === "quiet" ? "-" : "F";
        }
        return line;
    };

    test("is asked less often, to once in five rounds, and every round again once something arrives or the branch moves here", async () => {
        const { app, theirs, follower } = await workspace();
        expect(await roundsOf(follower, 17)).toBe("FF-F---F----F----");
        await pushTheirs(theirs, { "readme.md": "theirs\n" });
        expect(await roundsOf(follower, 1)).toBe("F");
        expect(await show(app, "readme.md")).toBe("theirs\n");
        expect(await roundsOf(follower, 5)).toBe("FF-F-");
        await commit(app, { "mine.txt": "mine\n" });
        expect(await roundsOf(follower, 5)).toBe("FF-F-");
        // What someone else already fetched here is not held back.
        await pushTheirs(theirs, { "more.txt": "theirs\n" }, "more");
        await sh(app, "fetch", "-q");
        expect(await follower.round()).toMatchObject([{ outcome: { status: "merged", commits: 1 } }]);
    });

    test("costs no counted git process a round, and no maintenance run after its fetch", async () => {
        const { app, follower } = await workspace();
        // The first two rounds learn which ref the branch follows and count against it.
        await roundsOf(follower, 2);
        const asked: string[] = [];
        observeGitCommands(({ dir, args }) => {
            if (dir === app) {
                asked.push(args.join(" "));
            }
        });
        const store = await stat(join(app, ".git", "objects"), { bigint: true });
        expect(await roundsOf(follower, 6)).toBe("-F---F");
        expect(asked).toEqual([]);
        // A maintenance run takes its lock in the object store, which moves the folder.
        expect((await stat(join(app, ".git", "objects"), { bigint: true })).mtimeNs).toBe(store.mtimeNs);
    });
});

// A sandbox with nothing to follow wakes for nothing: the clock is started and stopped by the changes that say so.
test("the clock runs only while the setting is on and a repo has a remote to follow", async () => {
    let on = true;
    let changed: () => void = () => {};
    const { root, app, origin, follower, heard } = await workspace({
        enabled: async () => on,
        changes: (listener) => {
            changed = listener;
            return () => {};
        },
    });
    await rm(app, { recursive: true });
    await newRepo(join(root, "local"));
    jest.useFakeTimers();
    try {
        follower.start();
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(jest.getTimerCount()).toBe(0);
        await sh(root, "clone", "-q", origin, app);
        changed();
        await waitFor(() => expect(jest.getTimerCount()).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(60_000);
        await waitFor(() => expect(heard).toHaveLength(1), SETTLES);
        on = false;
        changed();
        await waitFor(() => expect(jest.getTimerCount()).toBe(0), SETTLES);
    } finally {
        follower.stop();
        jest.useRealTimers();
    }
});
