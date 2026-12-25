import { spawnSync } from "node:child_process";
import { mkdir, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { newRepo, sh, tempDir, write } from "./git.testing.js";

// The `git` a shell here meets (bin/guard-shims/git): a move of the shared checkout off its main line is refused before
// git writes anything, as is a move of a conversation's own checkout (a linked worktree) onto that line, by any name git
// resolves to it, and a `worktree prune`, `repair`, `move` or `remove` where the sandbox keeps the git dir. Any other
// branch of a linked worktree, a repository outside the workspace, a file restore and every other command go straight
// to the real git. Driven as a shell drives it, on real repositories.

const SHIM_DIR = resolve(import.meta.dir, "../../bin/guard-shims");

// The shared checkout, its git dir kept beside it as the daemon keeps one; a conversation's checkout of it; and a
// repository the sandbox does not manage, with a linked worktree of its own.
const sandbox = async () => {
    const base = await realpath(await tempDir());
    const gits = join(base, "gits");
    await mkdir(gits);
    const root = await newRepo(join(base, "work"), { "a.txt": "a\n" }, join(gits, "root"));
    const outside = await newRepo(join(base, "elsewhere"), { "a.txt": "a\n" });
    const copy = join(base, "copy");
    for (const repo of [root, outside]) {
        await sh(repo, "branch", "feature");
        await sh(repo, "worktree", "add", "-q", repo === root ? copy : `${outside}-copy`, "-b", "agent/c1");
    }
    await sh(root, "config", "intentic.mainBranch", "main");
    const shim = (cwd: string, args: readonly string[], env: Record<string, string> = {}) => {
        const { status, stdout, stderr } = spawnSync("sh", [join(SHIM_DIR, "git"), ...args], {
            cwd,
            encoding: "utf8",
            // The mode is emptied, since the shell running this suite may be a hands-off turn's.
            env: { ...process.env, PATH: `${SHIM_DIR}:${process.env["PATH"] ?? ""}`, INTENTIC_WORKSPACE_ROOT: root, INTENTIC_GITS_ROOT: gits, INTENTIC_SANDBOX_MODE: "", ...env },
        });
        return { status, stdout: stdout.trim(), stderr };
    };
    return {
        base,
        root,
        outside,
        copy,
        shim,
        passes: (cwd: string, ...args: string[]) => expect([args.join(" "), shim(cwd, args)]).toEqual([args.join(" "), expect.objectContaining({ status: 0 })]),
        // Refused by the wrapper, in its own words, rather than by the git behind it.
        refuses: (cwd: string, words: string, commands: readonly (readonly string[])[], env?: Record<string, string>) => {
            for (const args of commands) {
                expect([args.join(" "), shim(cwd, args, env)]).toEqual([args.join(" "), expect.objectContaining({ status: 1, stderr: expect.stringContaining(words) })]);
            }
        },
        // Whether the restore put the file back as committed.
        restores: async (cwd: string, ...args: string[]) => {
            await write(cwd, { "a.txt": "changed\n" });
            expect(shim(cwd, args).status).toBe(0);
            expect([args.join(" "), await readFile(join(cwd, "a.txt"), "utf8")]).toEqual([args.join(" "), "a\n"]);
        },
    };
};

const headOf = (dir: string) => sh(dir, "symbolic-ref", "--short", "HEAD");

test("every spelling of a move off the main line is refused in the shared checkout, and nothing moves", async () => {
    const { base, root, refuses } = await sandbox();
    refuses(root, "stays on `main`", [
        ["checkout", "feature"],
        ["checkout", "-q", "feature"],
        ["checkout", "-b", "topic"],
        ["checkout", "--detach"],
        ["checkout", "-"],
        // A bare trailing separator names no path: git still switches.
        ["checkout", "feature", "--"],
        // Options as git's own parser takes them: clustered, abbreviated, given with `=`, or taking the next word.
        ["checkout", "-qb", "topic"],
        ["checkout", "-btopic"],
        ["checkout", "-d"],
        ["checkout", "--orphan=topic"],
        ["checkout", "--det"],
        ["checkout", "--conflict", "merge", "feature"],
        ["switch", "feature"],
        ["switch", "-c", "topic"],
        ["switch", "--detach", "main"],
        ["switch", "--det"],
        ["-c", "advice.detachedHead=false", "checkout", "HEAD~0"],
        ["symbolic-ref", "HEAD", "refs/heads/feature"],
    ]);
    refuses(base, "stays on `main`", [["-C", root, "checkout", "feature"]]);
    expect([await headOf(root), await sh(root, "branch", "--list", "topic")]).toEqual(["main", ""]);
});

test("the main line itself, a file restore, every other verb and another repository are git's own", async () => {
    const { root, outside, shim, passes, restores } = await sandbox();
    await restores(root, "checkout", "--", "a.txt");
    await restores(root, "checkout", "a.txt");
    await restores(root, "checkout", "-qf", "--", "a.txt");
    await restores(root, "checkout", "feature", "--", "a.txt");
    passes(root, "switch", "main");
    passes(root, "checkout", "-qf", "main");
    passes(root, "branch", "topic");
    expect(shim(root, ["symbolic-ref", "--short", "HEAD"]).stdout).toBe("main");
    // The real git's own answer and exit code, untouched.
    expect(shim(root, ["rev-parse", "--verify", "-q", "nothing-here"]).status).toBe(1);

    passes(outside, "checkout", "feature");
    passes(`${outside}-copy`, "checkout", "main");
    expect([await headOf(outside), await headOf(`${outside}-copy`)]).toEqual(["feature", "main"]);
});

test("a conversation's own checkout takes any branch but the main line, by no name git resolves to it nor any option spelling", async () => {
    const { base, root, copy, shim, passes, refuses, restores } = await sandbox();
    // `main` freed with git's own checkout, so what refuses below is the wrapper and not git's one-worktree-a-branch rule.
    // The copy was on main before its own branch, which makes main its `-` and `@{-1}`, and main is its upstream.
    await sh(root, "checkout", "-q", "feature");
    await sh(copy, "checkout", "-q", "main");
    await sh(copy, "checkout", "-q", "agent/c1");
    await sh(copy, "branch", "-q", "--set-upstream-to=main");
    const ONTO = "`main` is the shared workspace's line";
    refuses(copy, ONTO, [
        ["checkout", "main"],
        ["checkout", "refs/heads/main"],
        ["checkout", "main", "--"],
        ["checkout", "-B", "main"],
        ["checkout", "--ignore-other-worktrees", "main"],
        ["switch", "main"],
        ["switch", "--create=main"],
        ["symbolic-ref", "HEAD", "refs/heads/main"],
        ["checkout", "-"],
        ["checkout", "-q", "-"],
        ["checkout", "-", "--"],
        ["switch", "-"],
        ["checkout", "@{-1}"],
        ["switch", "@{-1}"],
        ["checkout", "@{u}"],
        ["switch", "agent/c1@{upstream}"],
        ["checkout", "-qB", "main"],
        ["checkout", "-qb", "main"],
        ["checkout", "-qBmain"],
        ["switch", "-qC", "main"],
        ["switch", "--force-cr=main"],
        ["switch", "--creat", "main"],
        ["checkout", "--orph=main"],
        ["checkout", "--ignore-oth", "feature"],
        ["checkout", "--conflict", "merge", "main"],
    ]);
    // The privacy sandbox shows a conversation its own checkout as /work: under the workspace root, and still its own.
    expect(shim(copy, ["checkout", "main"], { INTENTIC_WORKSPACE_ROOT: base }).status).toBe(1);
    expect(await headOf(copy)).toBe("agent/c1");
    await sh(copy, "branch", "-q", "--unset-upstream");
    await sh(root, "checkout", "-q", "main");

    // A restore from the main line, by its name or as the branch before, moves nothing.
    await restores(copy, "checkout", "main", "--", "a.txt");
    await restores(copy, "checkout", "-", "--", "a.txt");
    expect(await headOf(copy)).toBe("agent/c1");
    // A start point on the main line leaves HEAD on the new branch.
    passes(copy, "switch", "-c", "ci/fix", "main");
    expect(await headOf(copy)).toBe("ci/fix");
    // Two branches back is main all the same; one back is the copy's own branch.
    await sh(root, "checkout", "-q", "feature");
    refuses(copy, ONTO, [["checkout", "@{-2}"], ["switch", "@{-2}"]]);
    passes(copy, "checkout", "-");
    expect(await headOf(copy)).toBe("agent/c1");
    passes(copy, "switch", "@{-1}");
    expect(await headOf(copy)).toBe("ci/fix");
});

test("worktree prune, repair, move and remove are refused where the sandbox keeps the git dir, and are git's own elsewhere", async () => {
    const { base, root, outside, copy, passes, refuses } = await sandbox();
    // Another conversation's checkout, as the privacy sandbox shows it: its link registered, its directory not there.
    for (const dir of [root, outside]) {
        await sh(dir, "worktree", "add", "-q", `${dir}-hidden`, "-b", "agent/c2");
        await rm(`${dir}-hidden`, { recursive: true, force: true });
    }
    const KEPT = "keeps this repository's worktree links itself";
    refuses(root, KEPT, [
        ["worktree", "prune"],
        ["worktree", "prune", "-v"],
        ["worktree", "repair"],
        ["worktree", "remove", `${root}-hidden`],
        ["worktree", "remove", "--force", copy],
        ["worktree", "move", `${root}-hidden`, join(base, "moved")],
    ]);
    refuses(copy, KEPT, [["worktree", "prune"], ["worktree", "move", copy, join(base, "moved")]]);
    refuses(outside, KEPT, [["-C", root, "worktree", "prune"]]);
    // Inside the kept git dir itself, where git has no work tree.
    refuses(join(base, "gits", "root"), KEPT, [["worktree", "prune"]]);
    const listed = await sh(root, "worktree", "list");
    expect([listed.includes(`${root}-hidden`), listed.includes(copy)]).toEqual([true, true]);
    passes(root, "worktree", "add", "-q", join(base, "extra"), "-b", "agent/c3");
    passes(root, "worktree", "lock", join(base, "extra"));

    passes(outside, "worktree", "prune");
    expect(await sh(outside, "worktree", "list")).not.toContain(`${outside}-hidden`);
    passes(outside, "worktree", "remove", `${outside}-copy`);
});

// The shinobi-society audit (2026-11-17): every conversation's checkout shares one `refs/stash`, and agents' bare
// `git stash pop` took another conversation's entry.
test("in a conversation's own checkout, stash pop, apply and drop take only its own branch's entries, and clear is refused", async () => {
    const { base, root, copy: mine, passes, refuses } = await sandbox();
    const theirs = join(base, "theirs");
    await sh(root, "worktree", "add", "-q", theirs, "-b", "agent/c2");
    const stashIn = async (dir: string, text: string) => {
        await write(dir, { "a.txt": text });
        await sh(dir, "stash", "push", "-q");
    };
    const stashes = async () => (await sh(root, "stash", "list", "--format=%gs")).split("\n").map((line) => /agent\/c\d/.exec(line)?.[0]);
    const read = () => readFile(join(mine, "a.txt"), "utf8");

    // Nothing of its own yet: a bare pop is refused rather than taking the other checkout's.
    await stashIn(theirs, "theirs-1\n");
    refuses(mine, "no stash entry was made on this checkout's branch `agent/c1`", [["stash", "pop"]]);
    // Its own entry under someone else's newer one: the bare pop finds its own.
    await stashIn(mine, "mine-1\n");
    await stashIn(theirs, "theirs-2\n");
    passes(mine, "stash", "pop", "-q");
    expect([await read(), await stashes()]).toEqual(["mine-1\n", ["agent/c2", "agent/c2"]]);

    // Named: another branch's entry is refused by name, by number and by commit; its own goes through.
    const named = ["stash@{0}", "1", await sh(root, "rev-parse", "stash@{1}")];
    refuses(mine, "was stashed on another branch", named.flatMap((entry) => ["apply", "drop", "pop"].map((verb) => ["stash", verb, entry])));
    await stashIn(mine, "mine-2\n");
    passes(mine, "stash", "apply", "stash@{0}");
    expect(await read()).toBe("mine-2\n");
    passes(mine, "stash", "drop");
    expect(await stashes()).toEqual(["agent/c2", "agent/c2"]);

    refuses(mine, "would drop every conversation's stashes", [["stash", "clear"]]);
    passes(mine, "stash", "show", "stash@{0}");
    // The shared checkout itself is git's own.
    passes(root, "stash", "clear");
    expect(await sh(root, "stash", "list")).toBe("");
});

// A hands-off sandbox backs up by itself once work is accepted, so a turn's push from its own checkout (a linked worktree
// of a kept repo) is refused; the daemon tells a turn's shell the mode (INTENTIC_SANDBOX_MODE, turn-env.ts).
test("while hands-off, a turn's push from its own checkout is refused; the main tree, a person's terminal, a hands-on sandbox and a repository of its own push", async () => {
    const { base, root, outside, copy, shim, refuses } = await sandbox();
    const remote = join(base, "remote.git");
    await sh(base, "init", "-q", "--bare", remote);
    await sh(root, "remote", "add", "origin", remote);
    await sh(outside, "remote", "add", "origin", remote);
    const turn = { INTENTIC_SANDBOX_MODE: "hands-off" };
    const REFUSED = "this sandbox runs hands-off and backs up by itself when your turn ends";
    refuses(copy, REFUSED, [["push", "origin", "agent/c1"], ["push", "-u", "origin", "HEAD"]], turn);
    refuses(base, REFUSED, [["-C", copy, "push", "origin", "agent/c1"]], turn);
    expect(await sh(remote, "for-each-ref")).toBe("");

    const pushed = [
        shim(root, ["push", "-q", "origin", "main"], turn),
        shim(copy, ["push", "-q", "origin", "agent/c1:terminal"]),
        shim(copy, ["push", "-q", "origin", "agent/c1:hands-on"], { INTENTIC_SANDBOX_MODE: "hands-on" }),
        shim(`${outside}-copy`, ["push", "-q", "origin", "agent/c1:outside"], turn),
    ];
    expect(pushed.map(({ status }) => status)).toEqual([0, 0, 0, 0]);
    expect((await sh(remote, "for-each-ref", "--format=%(refname:short)")).split("\n")).toEqual(["hands-on", "main", "outside", "terminal"]);
});
