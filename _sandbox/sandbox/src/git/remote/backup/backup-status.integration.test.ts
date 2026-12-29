import { existsSync } from "node:fs";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { commit, pushTheirs, sh } from "../../git.testing.js";
import { prePush, treePrePush } from "../../ops/push-run.testing.js";
import { backingUp } from "./backup.testing.js";

// The backup engine over real git: when it sends, what a refusal becomes, and what clears it. When a
// problem holds the next send is backup-schedule.test.ts's.

test("hands-off, a commit goes once the repository is quiet, as one push", async () => {
    const h = await backingUp();
    const head = await commit(h.main);
    expect(await h.repo()).toMatchObject({ state: "waiting", branch: "main", remote: "origin", upstream: "origin/main", head, ahead: 1 });
    h.moved();
    h.moved();
    await h.settles({ state: "backed-up", ahead: 0, lastBackedUpAt: expect.any(Number) });
    expect(await h.remote()).toBe(head);
    expect(h.pushes).toEqual(["git push origin main: passed"]);
    expect(h.told).toEqual([]);
});

test("hands-on, nothing goes by itself: the branch reads manual until Back up now saves and sends it", async () => {
    const h = await backingUp({ mode: "hands-on" });
    const head = await h.save({ "b.txt": "b\n" });
    expect(await h.repo()).toMatchObject({ state: "manual", ahead: 1 });
    expect((await h.backup.now()).repos[0]?.state).toBe("waiting");
    await waitFor(async () => expect(await h.remote()).toBe(head), SETTLES);
    expect(h.saved).toEqual([["root"]]);
    // Noted once git has exited, a moment after the remote has the commit.
    await waitFor(() => expect(h.pushes).toHaveLength(1), SETTLES);
});

test("a branch with a remote and no upstream is published hands-off, and left to its owner hands-on", async () => {
    const h = await backingUp({ mode: "hands-on" });
    await sh(h.main, "checkout", "-q", "-b", "feature");
    const head = await h.save({ "b.txt": "b\n" });
    expect(await h.backup.landed("root")).toEqual({ status: "skipped", why: "not-published" });
    expect(await h.repo()).toMatchObject({ state: "not-published", branch: "feature", remote: "origin" });
    h.choose({ mode: "hands-off" });
    await h.settles({ state: "backed-up", upstream: "origin/feature" });
    expect(await h.remote("feature")).toBe(head);
});

test("a remote that moved on is a problem until following it merges, which sends at once", async () => {
    const h = await backingUp();
    await pushTheirs(h.theirs, { "c.txt": "theirs\n" });
    await h.save({ "b.txt": "mine\n" });
    await h.problem({ kind: "remote-ahead", command: "git push origin main" });
    expect(await h.follow()).toBe("merged");
    await h.settles({ state: "backed-up" });
    expect(await h.remote()).toBe(await sh(h.main, "rev-parse", "HEAD"));
    expect((await h.repo()).problem).toBeUndefined();
});

test("a hook's refusal holds until a new commit; met again it keeps its since and is told once; a press sends it", async () => {
    const h = await backingUp();
    await prePush(h.main, "echo 'lint: 1 problem' >&2\nexit 1");
    await h.save({ "b.txt": "b\n" });
    await h.problem({ kind: "hook", output: expect.stringContaining("lint: 1 problem") });
    const first = (await h.repo()).problem;
    await h.save({ "b.txt": "again\n" });
    await waitFor(async () => expect((await h.repo()).problem?.at).toBeGreaterThan(first?.at ?? 0), SETTLES);
    expect((await h.repo()).problem?.since).toBe(first?.since);
    expect(h.told).toEqual(["hook"]);
    expect(h.pushes).toHaveLength(2);

    // The press reads as waiting over the problem until its push goes, so `backup now --wait` waits for that push.
    await prePush(h.main, "exit 0");
    expect((await h.backup.now()).repos[0]?.state).toBe("waiting");
    await h.settles({ state: "backed-up" });
    expect((await h.repo()).problem).toBeUndefined();
});

test("while a jailed turn could have written the hooks, backing up by itself runs none of them", async () => {
    const h = await backingUp({}, "private");
    await treePrePush(h.main, "touch ran; exit 1");
    const head = await h.save({ "b.txt": "b\n" });
    await h.settles({ state: "backed-up" });
    expect(await h.remote()).toBe(head);
    expect(h.runs.state("root")).toMatchObject({ status: "passed", sentBy: "backup", hooksSkipped: "private" });
    expect(existsSync(join(h.main, "ran"))).toBe(false);
});

test("a gate holds the push as its problem until the person allows what it found; one that throws holds it too", async () => {
    const h = await backingUp();
    let broken = true;
    const from = await h.remote();
    h.backup.registerGate(async (context) => {
        if (broken) {
            throw new Error("git gone");
        }
        expect(context).toMatchObject({ repo: "root", dir: h.main, from });
        return context.allowedThrough === context.to ? undefined : { kind: "secret", reason: "a token in .env", findings: [{ path: ".env", rule: ".env file" }] };
    });
    await h.save({ ".env": "TOKEN=x\n" });
    await h.problem({ kind: "other", reason: "the check before backing up could not run: git gone" });
    broken = false;
    const head = await h.save({ ".env": "TOKEN=y\n" });
    await h.backup.now();
    await h.problem({ kind: "secret", findings: [{ path: ".env", rule: ".env file" }] });
    expect(await h.remote()).toBe(from);
    expect(h.pushes).toEqual([]);

    h.backup.allow("root", head);
    await h.settles({ state: "backed-up" });
    expect(await h.remote()).toBe(head);
});

test("following the remote into a clash is one feed line per new clash, over once following is current again", async () => {
    const h = await backingUp();
    const clash = { status: "conflicted", commits: 1, ahead: 1, paths: ["b.ts", "a.ts"] } as const;
    await commit(h.main);
    h.backup.followed([{ repo: "root", outcome: clash }]);
    await h.problem({ kind: "remote-clash", paths: ["a.ts", "b.ts"] });
    h.backup.followed([{ repo: "root", outcome: clash }]);
    h.backup.followed([{ repo: "root", outcome: { ...clash, paths: ["c.ts"] } }]);
    await waitFor(() => expect(h.feed).toEqual(["root: the remote has changes that clash with yours in a.ts, b.ts", "root: the remote has changes that clash with yours in c.ts"]), SETTLES);
    h.backup.followed([{ repo: "root", outcome: { status: "current", ahead: 1 } }]);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("a round that is current ends the clash the round before it met, though both are heard at once", async () => {
    const h = await backingUp();
    await commit(h.main);
    h.backup.followed([{ repo: "root", outcome: { status: "conflicted", commits: 1, ahead: 1, paths: ["a.ts"] } }]);
    h.backup.followed([{ repo: "root", outcome: { status: "current", ahead: 1 } }]);
    await waitFor(() => expect(h.feed).toEqual(["root: the remote has changes that clash with yours in a.ts"]), SETTLES);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined());
});

test("a pressed push that met the clash itself is that same problem, naming the files", async () => {
    const h = await backingUp({ mode: "hands-on" });
    await pushTheirs(h.theirs, { "a.txt": "theirs\n" });
    const theirs = await h.remote();
    await commit(h.main, { "a.txt": "mine\n" });
    h.runs.catchUpWith(async () => ({ status: "conflicted", commits: 1, ahead: 1, paths: ["a.txt"] }));
    await h.runs.start("root", h.main, { sentBy: "push" });
    await h.problem({ kind: "remote-clash", paths: ["a.txt"] });
    expect(await h.remote()).toBe(theirs);
});

test("a fetch the remote refused for its credential reads as auth, naming the host", async () => {
    const h = await backingUp();
    h.backup.followed([{ repo: "root", outcome: { status: "fetch-failed", reason: "fatal: Authentication failed for 'https://github.com/acme/site.git/'" } }]);
    await h.problem({ kind: "auth", host: "github.com" });
    h.backup.followed([{ repo: "root", outcome: { status: "current", ahead: 0 } }]);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("hands-off, a detached HEAD is a problem until a branch is checked out, but never while a rebase detaches it", async () => {
    const h = await backingUp();
    await commit(h.main, { "a.txt": "mine\n" });
    await sh(h.main, "checkout", "-q", "-b", "other", "HEAD~1");
    await commit(h.main, { "a.txt": "theirs\n" });
    await expect(sh(h.main, "rebase", "-q", "main")).rejects.toThrow();
    // Whoever runs the rebase is mid-way: a problem handed over would start a fix in the same tree under them.
    expect(await h.backup.landed("root")).toEqual({ status: "skipped", why: "detached" });
    expect((await h.repo()).problem).toBeUndefined();

    await sh(h.main, "rebase", "--abort");
    await sh(h.main, "checkout", "-q", "--detach");
    expect(await h.backup.landed("root")).toEqual({ status: "skipped", why: "detached" });
    expect(await h.repo()).toMatchObject({ state: "problem", problem: { kind: "other" } });
    await sh(h.main, "checkout", "-q", "main");
    expect((await h.repo()).problem).toBeUndefined();
    expect(h.pushes).toEqual([]);
});
