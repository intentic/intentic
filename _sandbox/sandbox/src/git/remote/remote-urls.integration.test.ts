import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { remoteUrlsOf } from "./remote-urls.js";

// The cache, valid while the config that holds the remotes keeps its mtime.

const counting = (): { git: GitRunner; calls: () => number } => {
    let calls = 0;
    return {
        git: (dir, args, env) => {
            calls += 1;
            return defaultGit(dir, args, env);
        },
        calls: () => calls,
    };
};

test("origin comes first, a repeat read costs no process, and a write to the config is read again, from a linked worktree too", async () => {
    const base = await tempDir();
    const main = await newRepo(join(base, "main"));
    await sh(main, "remote", "add", "fork", "https://github.com/me/web.git");
    await sh(main, "remote", "add", "origin", "https://github.com/acme/web.git");
    const linked = join(base, "linked");
    await sh(main, "worktree", "add", "-q", linked);
    for (const dir of [main, linked]) {
        const { git, calls } = counting();
        const first = await remoteUrlsOf(dir, git);
        expect(first.slice(1)).toEqual(["https://github.com/me/web.git"]);
        // A caller's own copy.
        first.push("https://example.com/injected.git");
        expect(await remoteUrlsOf(dir, git)).toHaveLength(2);
        expect(calls()).toBe(1);
        await sh(dir, "remote", "set-url", "origin", `git@gitlab.example.com:group/${calls()}.git`);
        // Stamped explicitly: two writes in one filesystem tick can share an mtime.
        const later = new Date(Date.now() + (dir === main ? 10_000 : 20_000));
        await utimes(join(main, ".git", "config"), later, later);
        expect((await remoteUrlsOf(dir, git))[0]).toBe("git@gitlab.example.com:group/1.git");
        expect(calls()).toBe(2);
    }
});

test("a checkout whose git dir is gone names no remote, and is asked again each time", async () => {
    const dir = await tempDir();
    await write(dir, { ".git": "gitdir: /elsewhere/.git/worktrees/w\n" });
    const { git, calls } = counting();
    expect([await remoteUrlsOf(dir, git), await remoteUrlsOf(dir, git), calls()]).toEqual([[], [], 2]);
});
