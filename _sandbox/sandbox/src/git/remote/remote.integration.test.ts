import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { createBranch, deleteBranch, listBranches } from "../ops/branches.js";
import { undoableAction } from "../ops/undo.js";
import { followTracked } from "./follow-upstream.js";
import { fetchRemote, pullRemote, pushBranch, remoteState } from "./remote.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-remote-"));
    tempDirs.push(dir);
    return dir;
};

const commit = async (dir: string, name: string, body: string): Promise<void> => {
    await writeFile(join(dir, name), `${body}\n`);
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", body);
};

// A clone with a real (local, bare) origin, enough to exercise fetch/pull/push without a network.
const cloned = async (): Promise<{ clone: string; origin: string }> => {
    const source = await temp();
    await sh(source, "init", "-q", "-b", "main");
    await commit(source, "a.txt", "one");

    const origin = await temp();
    await exec("git", ["clone", "-q", "--bare", source, origin]);

    const clone = await temp();
    await exec("git", ["clone", "-q", origin, clone]);
    await sh(clone, "config", "user.name", "t");
    await sh(clone, "config", "user.email", "t@t");
    return { clone, origin };
};

test("remoteState reports the remote, branch and upstream of a fresh clone as in sync", async () => {
    const { clone } = await cloned();
    const state = await remoteState(clone);
    expect(state.remote).toBe("origin");
    expect(state.branch).toBe("main");
    expect(state.upstream).toBe("origin/main");
    expect(state).toMatchObject({ ahead: 0, behind: 0 });
});

test("remoteState counts local commits as ahead", async () => {
    const { clone } = await cloned();
    await commit(clone, "b.txt", "two");
    expect(await remoteState(clone)).toMatchObject({ ahead: 1, behind: 0 });
});

test("remoteState counts upstream commits as behind, but only after a fetch", async () => {
    const { clone, origin } = await cloned();
    // Pushes from a second clone, so our clone's tracking ref goes stale.
    const other = await temp();
    await exec("git", ["clone", "-q", origin, other]);
    await sh(other, "config", "user.name", "t");
    await sh(other, "config", "user.email", "t@t");
    await commit(other, "c.txt", "three");
    await sh(other, "push", "-q", "origin", "main");

    // Not fetched yet, so the tracking ref hasn't moved: reading as in sync is real git semantics.
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 0 });

    expect(await fetchRemote(clone)).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 1 });
});

test("remoteState is total on a repo with no remote and no commits", async () => {
    const dir = await temp();
    await sh(dir, "init", "-q");
    // No branch either: one with no commit has nothing a push could send.
    const state = await remoteState(dir);
    expect(state).toEqual({ ahead: 0, behind: 0 });
});

// A clone of an empty repository: git checks out the default branch unborn and still writes its upstream config, so the
// branch reads as "remote, no upstream", which is a Publish whose push git refuses (`src refspec main does not match any`).
const emptyClone = async (): Promise<string> => {
    const origin = await temp();
    await sh(origin, "init", "-q", "--bare", "-b", "main");
    const clone = await temp();
    await exec("git", ["clone", "-q", origin, clone]);
    return clone;
};

test("remoteState offers nothing to publish for a clone of an empty repository", async () => {
    const clone = await emptyClone();
    expect(await remoteState(clone)).toEqual({ remote: "origin", ahead: 0, behind: 0 });
    // The Changes scan passes the branch its status read named, unborn or not.
    expect(await remoteState(clone, { branch: "main" })).toEqual({ remote: "origin", ahead: 0, behind: 0 });
});

test("pushBranch refuses a branch with no commits in its own words, and publishes it once it has one", async () => {
    const clone = await emptyClone();
    expect(await pushBranch(clone, {})).toEqual({ ok: false, reason: "main has no commits yet, so there is nothing to push; commit something first" });

    await commit(clone, "a.txt", "one");
    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ remote: "origin", branch: "main", upstream: "origin/main", ahead: 0 });
});

test("remoteState reports a remote but no upstream for a branch never pushed", async () => {
    const { clone } = await cloned();
    await createBranch(clone, "feature", undefined, true);
    const state = await remoteState(clone);
    expect(state.remote).toBe("origin");
    expect(state.branch).toBe("feature");
    expect(state.upstream).toBeUndefined();
});

// git lists remotes alphabetically; falling back to the first line would pick whichever name sorts first.
test("remoteState falls back to origin, not to whichever remote name sorts first", async () => {
    const { clone } = await cloned();
    await sh(clone, "remote", "add", "abandoned", "git@gitlab.com:acme/web.git");
    await createBranch(clone, "feature", undefined, true);
    expect(await sh(clone, "remote")).toBe("abandoned\norigin");

    const state = await remoteState(clone);
    expect(state.remote).toBe("origin");
    expect(state.upstream).toBeUndefined();
});

test("remoteState still falls back to the only remote there is when it isn't named origin", async () => {
    const { clone } = await cloned();
    await sh(clone, "remote", "rename", "origin", "upstream");
    await createBranch(clone, "feature", undefined, true);

    expect((await remoteState(clone)).remote).toBe("upstream");
});

// remoteState runs per repo on every Changes scan, so a spawn here multiplies across the scan; these pin the read order
// that keeps the steady state to one spawn.
const counted =
    (calls: string[][]): GitRunner =>
    (dir, args, env) => {
        calls.push([...args]);
        return defaultGit(dir, args, env);
    };

test("a tracking branch costs ONE spawn: no branch read, no remote listing", async () => {
    const { clone } = await cloned();
    const calls: string[][] = [];
    // The Changes scan already has the branch, from the same status pass that built the rows.
    const state = await remoteState(clone, { branch: "main" }, counted(calls));

    expect(state).toMatchObject({ remote: "origin", branch: "main", upstream: "origin/main", ahead: 0, behind: 0 });
    // for-each-ref alone carries the tracking ref, its remote, and the ahead/behind counts.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("for-each-ref");
});

test("only a branch with no upstream pays for the remote listing, which is where a publish has to go", async () => {
    const { clone } = await cloned();
    await sh(clone, "checkout", "-q", "-b", "unpushed");
    const calls: string[][] = [];
    const state = await remoteState(clone, { branch: "unpushed" }, counted(calls));

    expect(state).toMatchObject({ remote: "origin", branch: "unpushed", ahead: 0, behind: 0 });
    expect(state.upstream).toBeUndefined();
    expect(calls.map((args) => args[0])).toEqual(["for-each-ref", "remote"]);
});

test("a caller that knows no branch still gets a truthful answer, at the cost of the read it skipped", async () => {
    const { clone } = await cloned();
    const calls: string[][] = [];
    const state = await remoteState(clone, {}, counted(calls));

    expect(state).toMatchObject({ remote: "origin", branch: "main", upstream: "origin/main" });
    expect(calls.map((args) => args[0])).toEqual(["branch", "for-each-ref"]);
});

const AUTHOR = { name: "t", email: "t@t" };

// A second clone of the same origin, standing in for whoever pushes upstream meanwhile.
const upstreamPusher = async (origin: string): Promise<(name: string, body: string) => Promise<void>> => {
    const other = await temp();
    await exec("git", ["clone", "-q", origin, other]);
    return async (name, body) => {
        await commit(other, name, body);
        await sh(other, "push", "-q", "origin", "main");
    };
};

test("pullRemote fast-forwards a branch that is only behind, fetching first", async () => {
    const { clone, origin } = await cloned();
    const push = await upstreamPusher(origin);
    await push("c.txt", "three");

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
    expect(existsSync(join(clone, "c.txt"))).toBe(true);
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 0 });
});

test("a rejected first publish can sync the same remote branch before retrying", async () => {
    const { clone, origin } = await cloned();
    await sh(clone, "branch", "--unset-upstream");
    await commit(clone, "local.txt", "local");
    const push = await upstreamPusher(origin);
    await push("remote.txt", "remote");
    expect((await pushBranch(clone, {})).ok).toBe(false);

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });
    expect(await sh(clone, "log", "--format=%s", "-3")).toBe("local\nremote\none");
    // Sync alone does not change tracking; the successful publish establishes it.
    expect((await remoteState(clone)).upstream).toBeUndefined();
    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ upstream: "origin/main", ahead: 0, behind: 0 });
});

test("sync before a first publish preserves overlapping uncommitted work", async () => {
    const { clone, origin } = await cloned();
    await sh(clone, "branch", "--unset-upstream");
    await commit(clone, "local.txt", "local");
    const push = await upstreamPusher(origin);
    await push("a.txt", "theirs");
    await writeFile(join(clone, "a.txt"), "draft\n");
    const before = await sh(clone, "rev-parse", "HEAD");

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: false, reason: "uncommitted changes to a.txt overlap origin/main; commit or discard them, then sync" });
    expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(clone, "diff", "--", "a.txt")).toContain("+draft");
    expect((await remoteState(clone)).upstream).toBeUndefined();
});

test("sync does not guess a remote when the branch's upstream cannot be read", async () => {
    const { clone } = await cloned();
    const commands: string[] = [];
    const git: GitRunner = async (dir, args, env) => {
        commands.push(args[0]!);
        if (args[0] === "for-each-ref") {
            throw new Error("upstream read failed");
        }
        return defaultGit(dir, args, env);
    };
    expect(await pullRemote(clone, AUTHOR, git)).toEqual({ ok: false, reason: "upstream read failed" });
    expect(commands).toEqual(["branch", "for-each-ref"]);
});

test("sync before a first publish refuses unrelated histories without moving the branch", async () => {
    const { clone } = await cloned();
    await sh(clone, "branch", "--unset-upstream");
    await sh(clone, "checkout", "--orphan", "separate");
    await commit(clone, "local.txt", "separate history");
    await sh(clone, "branch", "-M", "main");
    const before = await sh(clone, "rev-parse", "HEAD");

    expect((await pullRemote(clone, AUTHOR)).ok).toBe(false);
    expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(clone, "log", "--format=%s")).toBe("separate history");
    expect(await sh(clone, "status", "--porcelain")).toBe("");
});

test("pullRemote replays diverged local commits onto upstream, keeping uncommitted work and making no merge", async () => {
    const { clone, origin } = await cloned();
    const push = await upstreamPusher(origin);
    await commit(clone, "local.txt", "local");
    await push("d.txt", "four");
    await writeFile(join(clone, "a.txt"), "edited, not committed\n");

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });

    expect(await sh(clone, "log", "--format=%s", "-3")).toBe("local\nfour\none");
    expect(await sh(clone, "rev-list", "--merges", "--count", "HEAD")).toBe("0");
    expect(await remoteState(clone)).toMatchObject({ ahead: 1, behind: 0 });
    expect(await sh(clone, "status", "--porcelain")).toBe("M a.txt");
});

// git 2.53 made `git replay` update the refs itself and print nothing; `replay.refAction=update` asks the same of any git
// that knows the key. The pull must still read the printed tip, or the branch moves under an index left at the old one.
test("pullRemote reads replay's printed tip even where config asks replay to update refs itself", async () => {
    const { clone, origin } = await cloned();
    await sh(clone, "config", "replay.refAction", "update");
    const push = await upstreamPusher(origin);
    await commit(clone, "local.txt", "local");
    await push("d.txt", "four");
    const printed: string[] = [];
    const git: GitRunner = async (dir, args, env) => {
        const result = await defaultGit(dir, args, env);
        if (args.includes("replay")) {
            printed.push(result.stdout);
        }
        return result;
    };

    expect(await pullRemote(clone, AUTHOR, git)).toEqual({ ok: true });

    expect(printed.join("")).toMatch(/^update refs\/heads\/main [0-9a-f]{40} [0-9a-f]{40}$/m);
    expect(await sh(clone, "log", "--format=%s", "-3")).toBe("local\nfour\none");
    expect(await sh(clone, "status", "--porcelain")).toBe("");
});

test("pullRemote leaves branch and tree as they were when a local commit conflicts with upstream", async () => {
    const { clone, origin } = await cloned();
    const push = await upstreamPusher(origin);
    await commit(clone, "a.txt", "mine");
    await push("a.txt", "theirs");
    const before = await sh(clone, "rev-parse", "HEAD");

    const result = await pullRemote(clone, AUTHOR);

    expect(result).toEqual({ ok: false, reason: "1 local commit conflict with origin/main; rebase in a terminal to resolve them" });
    expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(clone, "status", "--porcelain")).toBe("");
});

// Local work already brought level once, the way following the remote does it by itself (follow-upstream.ts): a merge
// commit the remote does not hold yet, above a local commit.
const followedOnce = async (): Promise<{ clone: string; push: (name: string, body: string) => Promise<void> }> => {
    const { clone, origin } = await cloned();
    const push = await upstreamPusher(origin);
    await commit(clone, "local.txt", "local");
    await push("d.txt", "four");
    expect(await fetchRemote(clone)).toEqual({ ok: true });
    const followed = await followTracked(clone, { branch: "main", upstream: "origin/main", remote: "origin" }, { author: AUTHOR });
    expect(followed).toMatchObject({ status: "merged" });
    return { clone, push };
};

test("pullRemote merges when the local commits already hold a merge, which no replay carries, and the push goes", async () => {
    const { clone, push } = await followedOnce();
    const before = await sh(clone, "rev-parse", "HEAD");
    await push("e.txt", "five");
    await writeFile(join(clone, "staged.txt"), "staged\n");
    await sh(clone, "add", "staged.txt");
    await writeFile(join(clone, "a.txt"), "edited, not committed\n");

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: true });

    // Every local commit keeps its sha: the new tip sits on both sides as they were.
    expect(await sh(clone, "log", "-1", "--format=%P|%s")).toBe(`${before} ${await sh(clone, "rev-parse", "origin/main")}|Merge remote-tracking branch 'origin/main'`);
    expect(existsSync(join(clone, "e.txt"))).toBe(true);
    expect(await sh(clone, "status", "--porcelain")).toBe("M a.txt\nA  staged.txt");
    expect(await undoableAction(clone)).toMatchObject({ kind: "pull", previousSha: before });
    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 0 });
});

test("pullRemote leaves branch and tree as they were when that merge conflicts with upstream", async () => {
    const { clone, push } = await followedOnce();
    await push("local.txt", "theirs");
    const before = await sh(clone, "rev-parse", "HEAD");

    expect(await pullRemote(clone, AUTHOR)).toEqual({ ok: false, reason: "2 local commits conflict with origin/main; merge in a terminal to resolve them" });

    expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(clone, "status", "--porcelain")).toBe("");
});

test("pullRemote names the uncommitted file in the way of a merge or a fast-forward, and leaves it", async () => {
    const merging = await followedOnce();
    const { clone: behind, origin } = await cloned();
    const pushBehind = await upstreamPusher(origin);
    for (const { clone, push } of [merging, { clone: behind, push: pushBehind }]) {
        await push("a.txt", "theirs");
        await writeFile(join(clone, "a.txt"), "draft\n");
        const before = await sh(clone, "rev-parse", "HEAD");

        const result = await pullRemote(clone, AUTHOR);

        expect(result).toEqual({ ok: false, reason: expect.stringMatching(/would be overwritten by merge: a\.txt$/) });
        expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
        expect(await sh(clone, "diff", "--", "a.txt")).toContain("+draft");
    }
});

test("pullRemote refuses, naming the file, when an uncommitted edit overlaps what the replay would move", async () => {
    const { clone, origin } = await cloned();
    const push = await upstreamPusher(origin);
    await commit(clone, "local.txt", "local");
    await push("a.txt", "theirs");
    await writeFile(join(clone, "a.txt"), "draft\n");
    const before = await sh(clone, "rev-parse", "HEAD");

    const result = await pullRemote(clone, AUTHOR);

    expect(result).toEqual({ ok: false, reason: "uncommitted changes to a.txt overlap origin/main; commit or discard them, then sync" });
    expect(await sh(clone, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(clone, "diff", "--", "a.txt")).toContain("+draft");
});

test("pushBranch sends the current branch and clears ahead", async () => {
    const { clone } = await cloned();
    await commit(clone, "b.txt", "two");
    expect(await remoteState(clone)).toMatchObject({ ahead: 1 });

    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 0 });
});

test("pushBranch publishes a never-pushed branch, so it comes back with a readable upstream", async () => {
    const { clone } = await cloned();
    await createBranch(clone, "feature", undefined, true);
    await commit(clone, "f.txt", "feature work");
    expect((await remoteState(clone)).upstream).toBeUndefined();

    // Without publishing, a push here would leave ahead/behind permanently unreadable (no tracking ref).
    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await remoteState(clone)).toMatchObject({ upstream: "origin/feature", ahead: 0, behind: 0 });
});

test("pushBranch never repoints an upstream the user already has", async () => {
    const { clone } = await cloned();
    await commit(clone, "b.txt", "two");
    await sh(clone, "branch", "--set-upstream-to=origin/main", "main");

    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await sh(clone, "config", "--get", "branch.main.merge")).toBe("refs/heads/main");
});

// A fork: `origin` (push target) plus `upstream` (pull source); git lists them alphabetically, so picking the first
// remote would push to the wrong repo while reporting ok.
const forked = async (): Promise<{ clone: string; origin: string; upstream: string }> => {
    const { clone, origin } = await cloned();
    const upstream = await temp();
    await exec("git", ["clone", "-q", "--bare", origin, upstream]);
    await sh(clone, "remote", "add", "upstream", upstream);
    await sh(clone, "fetch", "-q", "upstream");
    await sh(clone, "branch", "--set-upstream-to=upstream/main", "main");
    return { clone, origin, upstream };
};

test("remoteState names the branch's OWN remote, not the first one configured", async () => {
    const { clone } = await forked();
    const state = await remoteState(clone);
    expect(state.remote).toBe("upstream");
    expect(state.upstream).toBe("upstream/main");
});

test("pushBranch pushes to the remote the branch tracks, not the first one git lists", async () => {
    const { clone, origin, upstream } = await forked();
    await commit(clone, "b.txt", "two");
    expect(await remoteState(clone)).toMatchObject({ ahead: 1 });

    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await sh(upstream, "log", "-1", "--format=%s", "main")).toBe("two");
    expect(await sh(origin, "log", "-1", "--format=%s", "main")).toBe("one");
    expect(await remoteState(clone)).toMatchObject({ ahead: 0, behind: 0 });
});

test("pushBranch refuses when the upstream read fails, never planning a first push to another remote", async () => {
    const { clone, origin, upstream } = await forked();
    await commit(clone, "b.txt", "two");
    const forker: GitRunner = async (dir, args, env) => {
        if (args[0] === "for-each-ref") {
            throw new Error("git forker exited");
        }
        return defaultGit(dir, args, env);
    };

    expect(await pushBranch(clone, {}, forker)).toEqual({ ok: false, reason: "git forker exited" });
    expect(await sh(upstream, "log", "-1", "--format=%s", "main")).toBe("one");
    expect(await sh(origin, "log", "-1", "--format=%s", "main")).toBe("one");
    expect((await remoteState(clone)).upstream).toBe("upstream/main");
});

test("pushBranch publishes a never-pushed branch to the repo's configured remote", async () => {
    const { clone, origin } = await forked();
    // A brand-new branch tracks nothing, so it publishes to the repo's first configured remote by default.
    await createBranch(clone, "feature", undefined, true);
    await commit(clone, "f.txt", "work");

    expect(await pushBranch(clone, {})).toEqual({ ok: true });
    expect(await sh(origin, "rev-parse", "--verify", "feature")).not.toBe("");
    expect((await remoteState(clone)).upstream).toBe("origin/feature");
});

test("pushBranch reports a missing remote as a reason, not a throw", async () => {
    const dir = await temp();
    await sh(dir, "init", "-q", "-b", "main");
    await commit(dir, "a.txt", "one");
    expect(await pushBranch(dir, {})).toEqual({ ok: false, reason: "no remote configured" });
});

test("listBranches reports current, upstream and per-branch ahead/behind", async () => {
    const { clone } = await cloned();
    await commit(clone, "b.txt", "two");
    await createBranch(clone, "feature", undefined, false); // Created at HEAD, not checked out.

    const branches = await listBranches(clone);
    const main = branches.find((branch) => branch.name === "main");
    const feature = branches.find((branch) => branch.name === "feature");

    expect(main).toMatchObject({ current: true, upstream: "origin/main", ahead: 1, behind: 0 });
    // A branch with no upstream reads as zeros, not as an error.
    expect(feature).toMatchObject({ current: false, ahead: 0, behind: 0 });
    expect(feature?.upstream).toBeUndefined();
});

test("listBranches is empty on a repo with no commits", async () => {
    const dir = await temp();
    await sh(dir, "init", "-q");
    expect(await listBranches(dir)).toEqual([]);
});

test("createBranch can check out immediately, and deleteBranch refuses unmerged work without force", async () => {
    const { clone } = await cloned();
    await createBranch(clone, "feature", undefined, true);
    expect(await sh(clone, "branch", "--show-current")).toBe("feature");
    await commit(clone, "f.txt", "unmerged work");

    await sh(clone, "checkout", "-q", "main");
    // The refusal propagates so the UI offers a forced retry, rather than the daemon discarding commits silently.
    await expect(deleteBranch(clone, "feature", false)).rejects.toThrow();
    await deleteBranch(clone, "feature", true);
    expect((await listBranches(clone)).some((branch) => branch.name === "feature")).toBe(false);
});

test("listBranches flags a branch whose upstream was deleted on the remote as gone", async () => {
    const { clone, origin } = await cloned();
    await createBranch(clone, "feature", undefined, true);
    await commit(clone, "f.txt", "work");
    // First push of an untracked branch publishes it, giving it the upstream to later lose.
    await pushBranch(clone, {});

    // Deletes on the "remote", then fetches: the tracking ref vanishes but the config still names it.
    await sh(origin, "branch", "-D", "feature");
    await fetchRemote(clone);

    const feature = (await listBranches(clone)).find((branch) => branch.name === "feature");
    expect(feature?.gone).toBe(true);
});
