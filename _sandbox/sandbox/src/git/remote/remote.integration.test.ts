import { defaultGit, type GitRunner } from "@intentic/base/git";
import { createBranch, deleteBranch, listBranches } from "../ops/branches.js";
import { undoableAction } from "../ops/undo.js";
import { commit, newRepo, published, pushTheirs, sh, tempDir, write } from "../git.testing.js";
import { fetchTracked, followTracked } from "./follow-upstream.js";
import { fetchRemote, pullRemote, pushBranch, remoteState } from "./remote.js";

const AUTHOR = { name: "t", email: "t@t" };
const head = (dir: string): Promise<string> => sh(dir, "rev-parse", "HEAD");
const subjects = (dir: string, ref = "HEAD"): Promise<string> => sh(dir, "log", "--format=%s", ref);

// The daemon's git, with every read of the upstream failing.
const blind: GitRunner = async (dir, args, env) => {
    if (args[0] === "for-each-ref") {
        throw new Error("upstream read failed");
    }
    return defaultGit(dir, args, env);
};

describe("where a branch stands", () => {
    test("ahead counts local commits, behind what a fetch brought", async () => {
        const { clone, theirs } = await published();
        expect(await remoteState(clone)).toEqual({ remote: "origin", branch: "main", upstream: "origin/main", ahead: 0, behind: 0 });
        await commit(clone);
        await pushTheirs(theirs, { "c.txt": "c\n" });
        expect(await remoteState(clone)).toMatchObject({ ahead: 1, behind: 0 });
        expect(await fetchRemote(clone)).toEqual({ ok: true });
        expect(await remoteState(clone)).toMatchObject({ ahead: 1, behind: 1 });
    });

    test("no remote and no commit is nothing to send, nor is a clone of an empty repository", async () => {
        const base = await tempDir();
        await sh(base, "init", "-q", "--bare", "-b", "main", "origin");
        await sh(base, "clone", "-q", "origin", "clone");
        const clone = `${base}/clone`;
        expect(await remoteState(clone)).toEqual({ remote: "origin", ahead: 0, behind: 0 });
        // The Changes scan passes the branch its status read named, unborn or not.
        expect(await remoteState(clone, { branch: "main" })).toEqual({ remote: "origin", ahead: 0, behind: 0 });
        expect(await pushBranch(clone, {})).toEqual({ ok: false, reason: "main has no commits yet, so there is nothing to push; commit something first" });
        await commit(clone);
        expect(await pushBranch(clone, {})).toEqual({ ok: true });
        expect(await remoteState(clone)).toMatchObject({ upstream: "origin/main", ahead: 0 });

        await sh(clone, "remote", "remove", "origin");
        expect(await pushBranch(clone, {})).toEqual({ ok: false, reason: "no remote configured" });
    });

    // git lists remotes alphabetically, so its first line is whichever name sorts first.
    test("a branch never pushed goes to origin, else to the only remote there is; one that tracks another remote names that one", async () => {
        const { clone, origin } = await published();
        await sh(clone, "remote", "add", "fork", origin);
        await createBranch(clone, "feature", undefined, true);
        expect(await remoteState(clone)).toEqual({ remote: "origin", branch: "feature", ahead: 0, behind: 0 });
        await sh(clone, "fetch", "-q", "fork");
        await sh(clone, "branch", "-q", "--set-upstream-to=fork/main");
        expect(await remoteState(clone)).toMatchObject({ remote: "fork", upstream: "fork/main" });
        await sh(clone, "branch", "-q", "--unset-upstream");
        await sh(clone, "remote", "remove", "origin");
        expect((await remoteState(clone)).remote).toBe("fork");
    });

    // Asked of every repo on every Changes scan, so a spawn here multiplies across it.
    test("a tracking branch the caller names costs one git process", async () => {
        const { clone } = await published();
        const calls: (string | undefined)[] = [];
        const counted: GitRunner = (dir, args, env) => {
            calls.push(args[0]);
            return defaultGit(dir, args, env);
        };
        await remoteState(clone, { branch: "main" }, counted);
        expect(calls).toEqual(["for-each-ref"]);
    });
});

describe("pushing a branch", () => {
    test("goes to the remote it tracks, never the first one git lists, and leaves the upstream as it is", async () => {
        const { clone, origin } = await published();
        await sh(origin, "clone", "-q", "--bare", origin, `${origin}-upstream`);
        await sh(clone, "remote", "add", "upstream", `${origin}-upstream`);
        await sh(clone, "fetch", "-q", "upstream");
        await sh(clone, "branch", "-q", "--set-upstream-to=upstream/main");
        await commit(clone, {}, "two");
        // A failed read of the upstream must not plan a first push to another remote.
        expect(await pushBranch(clone, {}, blind)).toEqual({ ok: false, reason: "upstream read failed" });
        expect(await pushBranch(clone, {})).toEqual({ ok: true });
        expect(await subjects(`${origin}-upstream`, "main")).toBe("two\ninit");
        expect(await subjects(origin, "main")).toBe("init");
        expect(await remoteState(clone)).toMatchObject({ upstream: "upstream/main", ahead: 0, behind: 0 });
    });

    test("publishes one never pushed, and reads it as gone once the remote deleted it", async () => {
        const { clone, origin } = await published();
        await createBranch(clone, "feature", undefined, true);
        await commit(clone);
        expect(await pushBranch(clone, {})).toEqual({ ok: true });
        expect(await remoteState(clone)).toMatchObject({ upstream: "origin/feature", ahead: 0, behind: 0 });
        await sh(origin, "branch", "-D", "feature");
        await fetchRemote(clone);
        expect((await listBranches(clone)).find(({ name }) => name === "feature")?.gone).toBe(true);
    });
});

describe("syncing a branch", () => {
    test("one only behind fast-forwards, fetching first", async () => {
        const { clone, theirs } = await published();
        const pushed = await pushTheirs(theirs, { "c.txt": "c\n" });
        expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
        expect(await head(clone)).toBe(pushed);
    });

    // git 2.53 made `git replay` update the refs itself and print nothing, as `replay.refAction=update` asks of any git that
    // knows the key: the branch would move under an index left at the old tip.
    test.each([undefined, "update"])("diverged local commits are replayed onto upstream with no merge, uncommitted work kept (replay.refAction %s)", async (action) => {
        const { clone, theirs } = await published();
        if (action !== undefined) {
            await sh(clone, "config", "replay.refAction", action);
        }
        await commit(clone, { "local.txt": "local\n" }, "local");
        await pushTheirs(theirs, { "d.txt": "d\n" });
        await write(clone, { "readme.md": "edited, not committed\n" });
        expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
        expect(await subjects(clone)).toBe("local\ntheirs\ninit");
        expect(await sh(clone, "status", "--porcelain")).toBe("M readme.md");
    });

    test("a first publish the remote rejected can sync with the branch it would write, and then goes", async () => {
        const { clone, theirs } = await published();
        await sh(clone, "branch", "--unset-upstream");
        await commit(clone, { "local.txt": "local\n" }, "local");
        await pushTheirs(theirs, { "remote.txt": "remote\n" });
        expect((await pushBranch(clone, {})).ok).toBe(false);
        expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
        expect(await subjects(clone)).toBe("local\ntheirs\ninit");
        // Sync alone does not change tracking; the successful publish establishes it.
        expect((await remoteState(clone)).upstream).toBeUndefined();
        expect(await pushBranch(clone, {})).toEqual({ ok: true });
        expect(await remoteState(clone)).toMatchObject({ upstream: "origin/main", ahead: 0, behind: 0 });
    });

    // Local work already brought level once, the way following the remote does it: a merge the remote does not hold yet.
    const followedOnce = async () => {
        const made = await published();
        await commit(made.clone, { "local.txt": "local\n" }, "local");
        await pushTheirs(made.theirs, { "d.txt": "d\n" });
        await fetchTracked(made.clone, "origin");
        await followTracked(made.clone, { branch: "main", upstream: "origin/main", remote: "origin" }, { author: AUTHOR });
        return made;
    };

    test("local commits that already hold a merge, which no replay carries, are merged again, and the push goes", async () => {
        const { clone, theirs } = await followedOnce();
        const before = await head(clone);
        const pushed = await pushTheirs(theirs, { "e.txt": "e\n" }, "again");
        await write(clone, { "readme.md": "edited\n", "staged.txt": "staged\n" });
        await sh(clone, "add", "staged.txt");
        expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
        // Every local commit keeps its sha: the new tip sits on both sides as they were.
        expect(await sh(clone, "log", "-1", "--format=%P")).toBe(`${before} ${pushed}`);
        expect(await sh(clone, "status", "--porcelain")).toBe("M readme.md\nA  staged.txt");
        expect(await undoableAction(clone)).toMatchObject({ kind: "pull", previousSha: before });
        expect(await pushBranch(clone, {})).toEqual({ ok: true });
    });

    const diverged = async () => {
        const made = await published();
        await commit(made.clone, { "local.txt": "local\n" }, "local");
        return made;
    };

    test.each([
        ["a replay", diverged, "local.txt", "1 local commit conflict with origin/main; rebase in a terminal to resolve them"],
        ["a merge", followedOnce, "local.txt", "2 local commits conflict with origin/main; merge in a terminal to resolve them"],
        ["a replay over an uncommitted edit", diverged, "readme.md", "uncommitted changes to readme.md overlap origin/main; commit or discard them, then sync"],
        ["a merge over an uncommitted edit", followedOnce, "readme.md", /would be overwritten by merge: readme\.md$/],
        ["a fast-forward over an uncommitted edit", published, "readme.md", /would be overwritten by merge: readme\.md$/],
    ] as const)("%s that cannot go says why and leaves branch and tree as they were", async (_what, made, path, reason) => {
        const { clone, theirs } = await made();
        await pushTheirs(theirs, { [path]: "theirs\n" }, "clash");
        if (path === "readme.md") {
            await write(clone, { [path]: "draft\n" });
        }
        const before = [await head(clone), await sh(clone, "diff")];
        expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: false, reason: typeof reason === "string" ? reason : expect.stringMatching(reason) });
        expect([await head(clone), await sh(clone, "diff")]).toEqual(before);
    });

    test("an upstream that cannot be read, or histories that share nothing, move nothing", async () => {
        const { clone } = await published();
        expect(await pullRemote(clone, AUTHOR, blind)).toEqual({ ok: false, reason: "upstream read failed" });
        await sh(clone, "checkout", "-q", "--orphan", "separate");
        const separate = await commit(clone, {}, "separate history");
        await sh(clone, "branch", "-M", "main");
        expect((await pullRemote(clone, AUTHOR)).ok).toBe(false);
        expect([await head(clone), await sh(clone, "status", "--porcelain")]).toEqual([separate, ""]);
    });
});

test("deleting a branch refuses unmerged work unless forced", async () => {
    const dir = await newRepo(await tempDir());
    await createBranch(dir, "feature", undefined, true);
    await commit(dir);
    await sh(dir, "checkout", "-q", "main");
    // The refusal propagates so the UI offers a forced retry, rather than the daemon discarding commits silently.
    await expect(deleteBranch(dir, "feature", false)).rejects.toThrow();
    await deleteBranch(dir, "feature", true);
    expect((await listBranches(dir)).map(({ name }) => name)).toEqual(["main"]);
});
