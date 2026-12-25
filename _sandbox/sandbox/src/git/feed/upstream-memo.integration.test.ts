import { appendFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { commit, published, pushTheirs, sh, tempDir, write } from "../git.testing.js";
import { upstreamOf } from "../ops/branches.js";
import { remoteState } from "../remote/remote.js";
import { keptRemote } from "./upstream-memo.js";

// Where a branch stands against its upstream, answered from memory while the files it was read from stand: every answer
// must be the one git gives at that moment, whatever moved in between.

let asked: string[] = [];
beforeEach(() => {
    asked = [];
    observeGitCommands(({ args }) => void asked.push(args[0] ?? ""));
});
afterEach(() => observeGitCommands(() => undefined));

// What git answers now, through a runner of its own, which nothing is kept for.
const fresh: GitRunner = (dir, args, env) => defaultGit(dir, args, env);
// The kept answer, checked against git's own, with how many processes the kept one took.
const both = async (dir: string, branch = "main") => {
    const before = asked.length;
    const kept = await upstreamOf(dir, branch);
    const cost = asked.length - before;
    expect(kept).toEqual(await upstreamOf(dir, branch, fresh));
    return { ahead: kept.ahead, behind: kept.behind, upstream: kept.upstream, cost };
};
// Read until it is held: the first read learns which ref the branch follows, the second counts against it.
const settled = async (dir: string, branch = "main") => {
    await both(dir, branch);
    await both(dir, branch);
    return both(dir, branch);
};

test("costs git nothing while nothing moved, and is git's own answer after a commit, a fetch, a reset back and a pack", async () => {
    const { clone: dir, theirs } = await published();
    expect(await settled(dir)).toEqual({ ahead: 0, behind: 0, upstream: "origin/main", cost: 0 });
    await commit(dir);
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 0, cost: 1 });
    expect(await settled(dir)).toMatchObject({ ahead: 1, behind: 0, cost: 0 });
    // Only the remote's ref moves.
    await pushTheirs(theirs, {});
    await sh(dir, "fetch", "-q");
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 1, cost: 1 });
    await settled(dir);
    // Both refs back where they once stood together.
    await sh(dir, "reset", "-q", "--hard", "HEAD~1");
    expect(await both(dir)).toMatchObject({ ahead: 0, behind: 1 });
    await settled(dir);
    await sh(dir, "merge", "-q", "--ff-only", "origin/main");
    expect(await both(dir)).toMatchObject({ ahead: 0, behind: 0 });
    // Refs packed: other files, the same commits.
    await sh(dir, "pack-refs", "--all");
    expect(await settled(dir)).toMatchObject({ ahead: 0, behind: 0, cost: 0 });
});

test("follows the config: another upstream, none, and a remote's ref that is gone, which is never kept", async () => {
    const { clone: dir } = await published();
    await sh(dir, "push", "-q", "origin", "main:release");
    await settled(dir);
    await sh(dir, "branch", "-q", "--set-upstream-to=origin/release");
    expect(await both(dir)).toMatchObject({ upstream: "origin/release" });
    await settled(dir);
    await sh(dir, "branch", "-q", "--unset-upstream");
    expect(await both(dir)).toMatchObject({ upstream: undefined });
    expect(await settled(dir)).toMatchObject({ upstream: undefined, cost: 0 });
    await sh(dir, "branch", "-q", "--set-upstream-to=origin/main");
    await settled(dir);
    await sh(dir, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await settled(dir)).toMatchObject({ cost: 1 });
});

test("keeps nothing for a branch with no commit, or a config that includes another", async () => {
    const empty = await tempDir();
    await sh(empty, "init", "-q", "-b", "main");
    expect(await settled(empty)).toMatchObject({ cost: 1 });
    expect(await upstreamOf(empty, "main")).toMatchObject({ unborn: true });

    const { clone: dir } = await published();
    await write(dir, { more: "" });
    await appendFile(join(dir, ".git", "config"), `[include]\n\tpath = ${join(dir, "more")}\n`);
    expect(await settled(dir)).toMatchObject({ cost: 1 });
    await write(dir, { more: '[branch "main"]\n\tmerge = refs/heads/other\n' });
    await both(dir);
});

test("an answer git gave while a ref moved under it is not kept for the commits that come after", async () => {
    const { clone: dir, theirs } = await published();
    await settled(dir);
    await pushTheirs(theirs, {});
    await commit(dir);
    await sh(dir, "fetch", "-q");
    const tip = await sh(dir, "rev-parse", "origin/main");
    // Read with the remote's ref back at the old commit, which returns to the new one before the next read.
    await sh(dir, "update-ref", "refs/remotes/origin/main", "main~1");
    await settled(dir);
    await sh(dir, "update-ref", "refs/remotes/origin/main", tip);
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 1 });
    expect(await settled(dir)).toMatchObject({ ahead: 1, behind: 1, cost: 0 });
});

test("a linked worktree's branches and a shallow boundary that moved are read as git reads them", async () => {
    const { clone: dir, theirs } = await published();
    await pushTheirs(theirs, {});
    await pushTheirs(theirs, {});
    await sh(dir, "fetch", "-q");
    const linked = join(await tempDir(), "linked");
    await sh(dir, "worktree", "add", "-q", "-b", "side", "--track", linked, "origin/main");
    expect(await settled(linked, "side")).toMatchObject({ ahead: 0, behind: 0, cost: 0 });
    await commit(linked);
    expect(await both(linked, "side")).toMatchObject({ ahead: 1, behind: 0 });

    expect(await settled(dir)).toMatchObject({ behind: 2, cost: 0 });
    await write(dir, { ".git/shallow": `${await sh(dir, "rev-parse", "origin/main")}\n` });
    await utimes(join(dir, ".git", "shallow"), new Date(1_000_000), new Date(1_000_000));
    expect(await both(dir)).toMatchObject({ cost: 1 });
});

// The same for the remote of a branch that follows nothing, which `git remote` was asked at every scan of the Changes list
// (2026-12-22: 1,300 a day).
test("the remote of a branch with no upstream costs git nothing while the config stands, and follows every change to it", async () => {
    const { clone: dir } = await published();
    const config = join(dir, ".git", "config");
    await sh(dir, "branch", "-q", "--unset-upstream");
    const named = async () => {
        const before = asked.length;
        const { remote } = await remoteState(dir);
        const cost = asked.slice(before).filter((command) => command === "remote").length;
        expect(remote).toBe((await remoteState(dir, {}, fresh)).remote);
        return [remote, cost];
    };
    expect(await named()).toEqual(["origin", 1]);
    await commit(dir);
    expect(await named()).toEqual(["origin", 0]);
    await sh(dir, "remote", "rename", "origin", "backup");
    expect(await named()).toEqual(["backup", 1]);
    await sh(dir, "remote", "remove", "backup");
    expect(await named()).toEqual([undefined, 1]);
    expect(await named()).toEqual([undefined, 0]);
    // One written by hand, and one in a file the config includes, whose changes the config's own text does not show.
    await appendFile(config, '[remote "byhand"]\n\turl = https://example.test/repo.git\n');
    expect(await named()).toEqual(["byhand", 1]);
    await write(dir, { more: "" });
    await appendFile(config, `[include]\n\tpath = ${join(dir, "more")}\n`);
    expect(await named()).toEqual(["byhand", 1]);
    await write(dir, { more: '[remote "another"]\n\turl = https://example.test/other.git\n' });
    expect(await named()).toEqual(["another", 1]);
});

test("a remote read while the config changed under it is not kept, nor a read that failed", async () => {
    const { clone: dir } = await published();
    let reads = 0;
    const read = (meanwhile: () => Promise<unknown> = async () => undefined): Promise<string | undefined> =>
        keptRemote(dir, defaultGit, async () => {
            reads += 1;
            await meanwhile();
            return "read";
        });
    await read(() => sh(dir, "config", "some.key", "moved"));
    await read();
    await read();
    expect(reads).toBe(2);
    await sh(dir, "config", "some.key", "moved again");
    await expect(read(() => Promise.reject(new Error("no git")))).rejects.toThrow("no git");
    await read();
    expect(reads).toBe(4);
});
