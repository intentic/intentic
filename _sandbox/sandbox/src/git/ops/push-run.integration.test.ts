import { chmod, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { PUSH_SESSION } from "../../terminal/terminal-session.js";
import { commit, newRepo, published, pushTheirs, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { createOriginFollow, type OriginFollowDeps } from "../remote/follow-origin.js";
import type { CatchUp } from "./push-catch-up.js";
import { createPushRuns, type PushRuns } from "./push-run.js";
import { prePush, pushServices, treePrePush } from "./push-run.testing.js";

// Real git and hooks in a stand-in terminal (the real one would open tmux sessions): what this module decides about
// visibility, settlement, refusal and whose queue a push waits in, with every kind of refusal produced by real git.

// A clone one commit ahead of its origin: a push that has something to send.
const ahead = async () => {
    const at = await published();
    await commit(at.clone, { "b.txt": "mine\n" }, "mine");
    return at;
};

// Holds a push in its hook until `release`, which then answers `exit`.
const held = (dir: string, exit = 0): Promise<void> => prePush(dir, `while [ ! -e .git/go ]; do sleep 0.02; done; exit ${String(exit)}`);
const release = (dir: string): Promise<void> => write(dir, { ".git/go": "" });

const settled = async (runs: PushRuns, repo = "app"): Promise<PushRun> => {
    await waitFor(() => expect(runs.state(repo).status).not.toBe("running"), SETTLES);
    return runs.state(repo);
};
const inTerminal = (runs: PushRuns, repo = "app") => waitFor(() => expect(runs.state(repo).session).toBe(PUSH_SESSION), SETTLES);
const tipOf = (origin: string): Promise<string> => sh(origin, "log", "--format=%s", "-1", "main");

test("a push is running from the moment start answers, joined by a second press, and two repositories take turns in the one terminal", async () => {
    const [one, two] = [await ahead(), await ahead()];
    await held(one.clone);
    const { services, notified, feed, ran } = pushServices();
    const pushed: string[] = [];
    const runs = createPushRuns(services, (repo) => pushed.push(repo));
    expect(runs.state("one")).toMatchObject({ status: "idle", repo: "one" });
    await runs.start("one", one.clone, { sentBy: "push" });
    expect(runs.state("one")).toMatchObject({ status: "running", repo: "one", command: "git push origin main", output: "" });
    await runs.start("one", one.clone, {});
    await runs.start("two", two.clone, { sentBy: "backup" });
    await inTerminal(runs, "one");
    // Queued behind the first, it has no session until it actually starts.
    expect(runs.state("two").session).toBeUndefined();
    await release(one.clone);
    expect(await settled(runs, "one")).toMatchObject({ status: "passed", exitCode: 0 });
    expect(await settled(runs, "two")).toMatchObject({ status: "passed", session: PUSH_SESSION });
    // Each repository's last run stays readable past its end, with what sent it.
    expect(runs.held().map((run) => [run.repo, run.sentBy])).toEqual([["one", "push"], ["two", "backup"]]);
    expect({ pushed, ran: ran(), notified, feed }).toEqual({ pushed: ["one", "two"], ran: 2, notified: [], feed: [] });
    expect([await tipOf(one.origin), await tipOf(two.origin)]).toEqual(["mine", "mine"]);
});

// Of the refusal kinds, only the hook's says something about the code; the others are about getting it there.
test("a push that does not go says who refused it and why, and tells whoever is away", async () => {
    const hooked = await ahead();
    await prePush(hooked.clone, 'echo "typecheck failed; the push does not go" >&2; exit 1');
    const nowhere = await ahead();
    await sh(nowhere.clone, "remote", "set-url", "origin", join(await tempDir(), "does-not-exist.git"));
    const lonely = await newRepo(await tempDir());

    const { services, notified, feed, ran } = pushServices();
    const runs = createPushRuns(services);
    const end = async (dir: string): Promise<PushRun> => {
        await runs.start("app", dir, {});
        return settled(runs);
    };
    const byHook = await end(hooked.clone);
    expect(byHook).toMatchObject({ status: "failed", exitCode: 1, refusedBy: "hook", reason: `error: failed to push some refs to '${hooked.origin}'` });
    expect(byHook.output).toContain("typecheck failed; the push does not go");
    expect(await tipOf(hooked.origin)).toBe("init");
    expect(await end(nowhere.clone)).toMatchObject({ status: "failed", exitCode: 128, refusedBy: "transport", reason: "fatal: Could not read from remote repository." });
    expect(ran()).toBe(2);
    // Nothing ran, and the owner still asked for a push that went nowhere.
    expect(await end(lonely)).toMatchObject({ status: "error", reason: "no remote configured", output: "" });
    expect(ran()).toBe(2);
    expect(notified).toEqual(["Push failed", "Push failed", "Push couldn't run"]);
    expect(feed).toEqual(["git.push_refused", "git.push_refused", "git.push_refused"]);
});

/* A HOOK A JAILED TURN COULD HAVE WRITTEN (2026-12-29). A repository that keeps its hooks in the tree hands them to
   whoever edits the tree, and the push that ran them is root's, outside the jail. */
describe("while turns here may run in the jail", () => {
    const hooked = async (script: string) => {
        const at = await ahead();
        await treePrePush(at.clone, script);
        return at;
    };

    test.each(["private", "invitee"] as const)("a push (%s) runs none of the repository's hooks, and the run says so and why", async (why) => {
        const { clone, origin } = await hooked("touch ran; exit 1");
        const { services } = pushServices(why);
        const runs = createPushRuns(services);
        // Backing up by itself, and a Push pressed.
        for (const sentBy of ["backup", "push"] as const) {
            const head = await commit(clone, {}, sentBy);
            await runs.start("app", clone, { sentBy });
            expect(await settled(runs)).toMatchObject({ status: "passed", sentBy, hooksSkipped: why, command: "git -c core.hooksPath=/dev/null push origin main" });
            expect(await sh(origin, "rev-parse", "main")).toBe(head);
        }
        expect(await stat(join(clone, "ran")).catch(() => "no hook ran")).toBe("no hook ran");
    });

    test("a push of a repository with no pre-push hook skipped nothing, and says nothing of it", async () => {
        const plain = await ahead();
        const { services } = pushServices("private");
        const runs = createPushRuns(services);
        await runs.start("app", plain.clone, {});
        const run = await settled(runs);
        expect([run.status, run.hooksSkipped]).toEqual(["passed", undefined]);
    });

    test("a push that did not go is never called the hook's refusal", async () => {
        const { clone, origin } = await hooked("exit 1");
        const { services } = pushServices("invitee");
        const runs = createPushRuns(services);
        await sh(clone, "push", "-q", "--no-verify", "origin", "main");
        await commit(clone, {}, "mine");
        await write(origin, { "hooks/pre-receive": "#!/bin/sh\necho 'not today' >&2\nexit 1\n" });
        await chmod(join(origin, "hooks", "pre-receive"), 0o755);
        await runs.start("app", clone, {});
        expect(await settled(runs)).toMatchObject({ status: "failed", refusedBy: "remote", hooksSkipped: "invitee" });
        // One git gave up on by itself, which reads as a hook's wherever one ran.
        await sh(clone, "tag", "main");
        await runs.start("app", clone, {});
        const unsent = await settled(runs);
        expect([unsent.status, unsent.refusedBy]).toEqual(["failed", undefined]);
        expect(unsent.output).toContain("src refspec main matches more than one");
    });
});

test("where no turn may run in the jail, a hook kept in the tree runs as before and its refusal stops the push", async () => {
    const { clone, origin } = await ahead();
    await treePrePush(clone, "exit 1");
    const { services } = pushServices();
    const runs = createPushRuns(services);
    await runs.start("app", clone, {});
    const run = await settled(runs);
    expect(run).toMatchObject({ status: "failed", refusedBy: "hook", command: "git push origin main" });
    expect(run.hooksSkipped).toBeUndefined();
    expect(await tipOf(origin)).toBe("init");
});

// Bringing the remote's commits in as the daemon does (remote/follow-origin.ts), over the workspace that holds `clone`.
const catchUpIn = (clone: string, over: Partial<OriginFollowDeps> = {}): CatchUp => {
    const follow = createOriginFollow({
        workspace: { root: dirname(clone) },
        enabled: async () => false,
        mainTreeBusy: () => false,
        agentWorktrees: { withRepoLock: (_repo, task) => task(), repoBusy: () => false },
        history: { snapshot: async () => undefined, notifyUserWrite: () => undefined },
        logger: silentLogger,
        ...over,
    });
    return (_repo, branch) => follow.catchUp(basename(clone), branch);
};

/* A PUSH THAT MEETS A REMOTE THAT MOVED ON (2026-12-24: a pull request merged while 30 commits were going out). */
describe("a pressed push the remote refuses for having newer commits", () => {
    const PRESSED = { sentBy: "push" } as const;
    const REFUSED = "! [rejected] main -> main (fetch first)";
    // A clone one ahead of an origin that gained `theirs`, and a push run that catches up as the daemon does.
    const movedOn = async (theirs: Record<string, string>, over?: Partial<OriginFollowDeps>) => {
        const at = await ahead();
        await pushTheirs(at.theirs, theirs);
        const fakes = pushServices();
        const runs = createPushRuns(fakes.services);
        const bring = catchUpIn(at.clone, over);
        runs.catchUpWith(bring);
        const press = async (options = {}): Promise<PushRun> => {
            await runs.start("app", at.clone, { ...PRESSED, ...options });
            return settled(runs);
        };
        return { ...at, ...fakes, runs, bring, press };
    };

    test("brings them in and goes again as one run, out of its terminal meanwhile, telling nobody it was ever refused", async () => {
        const { clone, origin, runs, bring, press, ran, notified, feed } = await movedOn({ "c.txt": "theirs\n" });
        let during: PushRun | undefined;
        runs.catchUpWith((repo, branch) => {
            during = runs.state("app");
            return bring(repo, branch);
        });
        const ended: PushRun[] = [];
        runs.onSettled((run) => ended.push(run));
        const run = await press();
        expect(run).toMatchObject({ status: "passed", broughtIn: 1 });
        expect([run.reason, run.refusedBy, run.stoppedBy]).toEqual([undefined, undefined, undefined]);
        expect([during?.status, during?.session]).toEqual(["running", undefined]);
        // Both sides' work is on the remote, and here.
        expect(await sh(origin, "ls-tree", "--name-only", "main")).toBe("b.txt\nc.txt\nreadme.md");
        expect(await sh(clone, "rev-parse", "HEAD")).toBe(await sh(origin, "rev-parse", "main"));
        expect({ ran: ran(), ended: ended.length, notified, feed }).toEqual({ ran: 2, ended: 1, notified: [], feed: [] });
    });

    test("stops at a clash, or at uncommitted work the commits would overwrite, naming the files with nothing changed here", async () => {
        const clash = await movedOn({ "b.txt": "theirs\n" });
        const head = await sh(clash.clone, "rev-parse", "HEAD");
        const refused = await clash.press();
        expect(refused).toMatchObject({
            status: "failed",
            refusedBy: "remote",
            reason: "the remote has changes that clash with yours in b.txt",
            stoppedBy: { kind: "clash", paths: ["b.txt"] },
        });
        expect([refused.broughtIn, clash.ran(), clash.notified]).toEqual([undefined, 1, ["Push failed"]]);
        expect(await sh(clash.clone, "rev-parse", "HEAD")).toBe(head);
        expect(await sh(clash.clone, "status", "--porcelain")).toBe("");

        const dirty = await movedOn({ "readme.md": "theirs\n" });
        await write(dirty.clone, { "readme.md": "half-written\n" });
        expect(await dirty.press()).toMatchObject({ status: "failed", refusedBy: "remote", stoppedBy: { kind: "uncommitted", paths: ["readme.md"] } });
        expect(await readFile(join(dirty.clone, "readme.md"), "utf8")).toBe("half-written\n");
    });

    test("is refused as git said it, nothing moved, while an agent works in the main tree or for a branch not checked out", async () => {
        const busy = await movedOn({ "c.txt": "theirs\n" }, { mainTreeBusy: () => true });
        const elsewhere = await movedOn({ "c.txt": "theirs\n" });
        await sh(elsewhere.clone, "switch", "-q", "-c", "elsewhere", "--track", "origin/main");
        for (const { clone, press } of [busy, elsewhere]) {
            const head = await sh(clone, "rev-parse", "HEAD");
            const run = await press({ branch: "main" });
            expect(run).toMatchObject({ status: "failed", refusedBy: "remote", reason: REFUSED });
            expect(run.stoppedBy).toBeUndefined();
            expect(await sh(clone, "rev-parse", "HEAD")).toBe(head);
        }
    });

    test("gives up on a remote that moves again every time, rather than chase it", async () => {
        const { theirs, runs, bring, press, ran } = await movedOn({ "c0.txt": "first\n" });
        let moves = 0;
        runs.catchUpWith(async (repo, branch) => {
            const outcome = await bring(repo, branch);
            moves += 1;
            await pushTheirs(theirs, { [`c${String(moves)}.txt`]: "again\n" });
            return outcome;
        });
        expect(await press()).toMatchObject({ status: "failed", refusedBy: "remote", broughtIn: 2 });
        expect(ran()).toBe(3);
    });

    test("runs the pre-push hook over what came in, and a hook that refuses it is the hook's refusal", async () => {
        const { clone, press } = await movedOn({ "c.txt": "theirs\n" });
        await prePush(clone, "test ! -f c.txt");
        expect(await press()).toMatchObject({ status: "failed", refusedBy: "hook", broughtIn: 1 });
    });

    test("stopped by hand while the commits come in, is cancelled and never goes", async () => {
        const { runs, bring, press, ran, notified } = await movedOn({ "b.txt": "theirs\n" });
        runs.catchUpWith((repo, branch) => {
            runs.cancel("app");
            return bring(repo, branch);
        });
        expect((await press()).status).toBe("cancelled");
        expect([ran(), notified]).toEqual([1, []]);
    });

    test("is not what backing up by itself or a review branch does: those settle refused", async () => {
        for (const options of [{ sentBy: "backup" as const }, { onto: "intentic/main" }]) {
            const { origin, runs, press } = await movedOn({ "c.txt": "theirs\n" });
            await sh(origin, "branch", "intentic/main", "main");
            const catches = jest.fn(async () => ({ status: "current", ahead: 1 }) as const);
            runs.catchUpWith(catches);
            expect(await press(options)).toMatchObject({ status: "failed", refusedBy: "remote" });
            expect(catches).toHaveBeenCalledTimes(0);
        }
    });
});

// The back-up rule's ask (conversations/land/settle/push-landed.ts): a commit made while a push runs may be one that push never
// read, so `again` owes the repo one more push after it, and several asks fold into that one.
test("a start asked again while one runs pushes once more after it, and every settle is heard", async () => {
    const { clone, origin } = await ahead();
    await held(clone);
    const { services, ran } = pushServices();
    const runs = createPushRuns(services);
    const heard: string[] = [];
    runs.onSettled((run) => heard.push(run.status));
    await runs.start("app", clone, {});
    await inTerminal(runs);
    await commit(clone, { "c.txt": "later\n" }, "later");
    await runs.start("app", clone, { again: true });
    await runs.start("app", clone, { again: true });
    await release(clone);
    await waitFor(() => expect(heard).toEqual(["passed", "passed"]), SETTLES);
    expect(ran()).toBe(2);
    expect(await tipOf(origin)).toBe("later");
});

test("a cancelled push is cancelled, not failed, tells nobody, and drops the push owed after it", async () => {
    const { clone, origin } = await ahead();
    await held(clone, 1);
    const { services, notified } = pushServices();
    const runs = createPushRuns(services);
    await runs.start("app", clone, {});
    await runs.start("app", clone, { again: true, sentBy: "backup" });
    await inTerminal(runs);
    runs.cancel("app");
    const run = await settled(runs);
    expect([run.status, run.refusedBy, notified]).toEqual(["cancelled", undefined, []]);
    expect(await tipOf(origin)).toBe("init");
    // The next push is the one pressed now, never the one that was owed.
    await prePush(clone, "exit 0");
    await runs.start("app", clone, { sentBy: "push" });
    expect(await settled(runs)).toMatchObject({ status: "passed", sentBy: "push" });
    await release(clone);
});
