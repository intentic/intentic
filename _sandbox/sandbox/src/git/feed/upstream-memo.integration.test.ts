import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { upstreamOf } from "../ops/branches.js";
import { remoteState } from "../remote/remote.js";
import { keptRemote } from "./upstream-memo.js";

// Where a branch stands against its upstream, answered from memory while the files it was read from stand: every answer
// must be the one git gives at that moment, whatever moved in between.

const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

const tempDirs: string[] = [];
let asked: string[] = [];
beforeEach(() => {
    asked = [];
    observeGitCommands(({ args }) => void asked.push(args[0] ?? ""));
});
afterEach(async () => {
    observeGitCommands(() => undefined);
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-upstream-"));
    tempDirs.push(dir);
    return dir;
};

const commit = (dir: string, message: string): void => void git(dir, "commit", "-q", "--allow-empty", "-m", message);

// A clone of a bare origin with one commit, and a second clone that pushes to it.
const cloned = async (): Promise<{ readonly dir: string; readonly push: (message: string) => void }> => {
    const source = await temp();
    git(source, "init", "-q");
    commit(source, "one");
    const origin = await temp();
    git(source, "clone", "-q", "--bare", source, origin);
    const [dir, other] = [await temp(), await temp()];
    git(source, "clone", "-q", origin, dir);
    git(source, "clone", "-q", origin, other);
    return {
        dir,
        push: (message) => {
            commit(other, message);
            git(other, "push", "-q", "origin", "main");
        },
    };
};

// What git answers now, through a runner of its own, which nothing is kept for.
const fresh: GitRunner = async (dir, args, env) => defaultGit(dir, args, env);
// The kept answer beside git's own, with how many processes the kept one took.
const both = async (dir: string, branch = "main") => {
    const before = asked.length;
    const kept = await upstreamOf(dir, branch);
    const cost = asked.length - before;
    expect(kept).toEqual(await upstreamOf(dir, branch, fresh));
    return { ahead: kept.ahead, behind: kept.behind, upstream: kept.upstream, cost };
};
// Read until it is held: the first read learns which ref the branch follows, the second counts against it.
const settle = async (dir: string, branch = "main"): Promise<void> => {
    await upstreamOf(dir, branch);
    await upstreamOf(dir, branch);
};

test("costs git nothing while nothing moved, and is git's own answer after a commit, a fetch, a push and a reset back", async () => {
    const { dir, push } = await cloned();
    await settle(dir);
    expect(await both(dir)).toEqual({ ahead: 0, behind: 0, upstream: "origin/main", cost: 0 });

    commit(dir, "mine");
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 0, cost: 1 });
    await settle(dir);
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 0, cost: 0 });

    // Only the remote's ref moves.
    push("theirs");
    git(dir, "fetch", "-q");
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 1, cost: 1 });
    await settle(dir);

    // Both refs back where they once stood together.
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    expect(await both(dir)).toMatchObject({ ahead: 0, behind: 1 });
    await settle(dir);
    git(dir, "merge", "-q", "--ff-only", "origin/main");
    expect(await both(dir)).toMatchObject({ ahead: 0, behind: 0 });
    // Refs packed: other files, the same commits.
    git(dir, "pack-refs", "--all");
    await settle(dir);
    expect(await both(dir)).toMatchObject({ ahead: 0, behind: 0, cost: 0 });
});

test("follows the config: another upstream, none, and a remote's ref that is gone", async () => {
    const { dir } = await cloned();
    git(dir, "push", "-q", "origin", "main:release");
    await settle(dir);
    git(dir, "branch", "-q", "--set-upstream-to=origin/release");
    expect(await both(dir)).toMatchObject({ upstream: "origin/release" });
    await settle(dir);
    git(dir, "branch", "-q", "--unset-upstream");
    expect(await both(dir)).toMatchObject({ upstream: undefined });
    await settle(dir);
    expect(await both(dir)).toMatchObject({ upstream: undefined, cost: 0 });
    git(dir, "branch", "-q", "--set-upstream-to=origin/main");
    await settle(dir);
    // A ref the files do not hold is never kept.
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await both(dir)).toMatchObject({ cost: 1 });
    expect(await both(dir)).toMatchObject({ cost: 1 });
});

test("keeps nothing for a branch with no commit, a config that includes another, or a runner of the caller's own", async () => {
    const empty = await temp();
    git(empty, "init", "-q");
    await settle(empty);
    expect(await both(empty)).toMatchObject({ cost: 1 });
    expect(await upstreamOf(empty, "main")).toMatchObject({ unborn: true });

    const { dir } = await cloned();
    await settle(dir);
    const more = join(await temp(), "more");
    await writeFile(more, "");
    await appendFile(join(dir, ".git", "config"), `[include]\n\tpath = ${more}\n`);
    await settle(dir);
    expect(await both(dir)).toMatchObject({ cost: 1 });
    await writeFile(more, '[branch "main"]\n\tmerge = refs/heads/other\n');
    await both(dir);
});

test("an answer git gave while a ref moved under it is not kept for the commits that come after", async () => {
    const { dir, push } = await cloned();
    await settle(dir);
    push("theirs");
    commit(dir, "mine");
    git(dir, "fetch", "-q");
    const [mine, theirs] = [git(dir, "rev-parse", "main"), git(dir, "rev-parse", "origin/main")];
    // Read with the remote's ref back at the old commit, which returns to the new one before the next read.
    git(dir, "update-ref", "refs/remotes/origin/main", `${mine}~1`);
    await settle(dir);
    git(dir, "update-ref", "refs/remotes/origin/main", theirs);
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 1 });
    await settle(dir);
    expect(await both(dir)).toMatchObject({ ahead: 1, behind: 1, cost: 0 });
});

test("a linked worktree's branches and a shallow boundary that moved are read as git reads them", async () => {
    const { dir, push } = await cloned();
    push("two");
    push("three");
    git(dir, "fetch", "-q");
    const linked = join(await temp(), "linked");
    git(dir, "worktree", "add", "-q", "-b", "side", "--track", linked, "origin/main");
    await settle(linked, "side");
    expect(await both(linked, "side")).toMatchObject({ ahead: 0, behind: 0, cost: 0 });
    commit(linked, "side");
    expect(await both(linked, "side")).toMatchObject({ ahead: 1, behind: 0 });

    await settle(dir);
    expect(await both(dir)).toMatchObject({ behind: 2, cost: 0 });
    const shallow = join(dir, ".git", "shallow");
    await writeFile(shallow, `${git(dir, "rev-parse", "origin/main")}\n`);
    await utimes(shallow, new Date(1_000_000), new Date(1_000_000));
    expect(await both(dir)).toMatchObject({ cost: 1 });
});

// The same for the remote of a branch that follows nothing, which `git remote` was asked at every scan of the Changes list
// (2026-12-22: 1,300 a day).
test("the remote of a branch with no upstream costs git nothing while the config stands, and follows every change to it", async () => {
    const { dir } = await cloned();
    git(dir, "branch", "-q", "--unset-upstream");
    const named = async () => {
        const before = asked.length;
        const { remote } = await remoteState(dir);
        const cost = asked.slice(before).filter((command) => command === "remote").length;
        expect(remote).toBe((await remoteState(dir, {}, fresh)).remote);
        return { remote, cost };
    };
    expect(await named()).toEqual({ remote: "origin", cost: 1 });
    expect(await named()).toEqual({ remote: "origin", cost: 0 });
    // A commit is no change to the config.
    commit(dir, "mine");
    expect(await named()).toEqual({ remote: "origin", cost: 0 });

    git(dir, "remote", "rename", "origin", "backup");
    expect(await named()).toEqual({ remote: "backup", cost: 1 });
    git(dir, "remote", "add", "origin", "https://example.test/repo.git");
    expect(await named()).toEqual({ remote: "origin", cost: 1 });
    git(dir, "remote", "remove", "origin");
    git(dir, "remote", "remove", "backup");
    expect(await named()).toEqual({ remote: undefined, cost: 1 });
    expect(await named()).toEqual({ remote: undefined, cost: 0 });

    // One written by hand, and one in a file the config includes, whose changes the config's own text does not show.
    await appendFile(join(dir, ".git", "config"), '[remote "byhand"]\n\turl = https://example.test/repo.git\n');
    expect(await named()).toEqual({ remote: "byhand", cost: 1 });
    const more = join(await temp(), "more");
    await writeFile(more, "");
    await appendFile(join(dir, ".git", "config"), `[include]\n\tpath = ${more}\n`);
    expect(await named()).toEqual({ remote: "byhand", cost: 1 });
    await writeFile(more, '[remote "another"]\n\turl = https://example.test/other.git\n');
    expect(await named()).toEqual({ remote: "another", cost: 1 });
});

test("a remote read while the config changed under it is not kept, nor a read that failed", async () => {
    const { dir } = await cloned();
    let reads = 0;
    const read = (meanwhile: () => void = () => undefined): Promise<string | undefined> =>
        keptRemote(dir, defaultGit, async () => {
            reads += 1;
            meanwhile();
            return "read";
        });
    await read(() => void git(dir, "config", "some.key", "moved"));
    await read();
    await read();
    expect(reads).toBe(2);

    git(dir, "config", "some.key", "moved again");
    const failing = read(() => {
        throw new Error("no git");
    });
    await expect(failing).rejects.toThrow("no git");
    await read();
    expect(reads).toBe(4);
});
