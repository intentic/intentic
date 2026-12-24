import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { PUSH_SESSION } from "../../terminal/terminal-session.js";
import { createOriginFollow, type OriginFollowDeps } from "../remote/follow-origin.js";
import type { CatchUp } from "./push-catch-up.js";
import { createPushRuns, type PushRunDeps } from "./push-run.js";

// Real git and hooks, a fake terminal (the real one would open actual tmux sessions) keeping the real one's contract: tests
// what this module decides about visibility, settlement, refusal and whose queue it waits in, with all three refusal kinds
// produced by real git.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-push-run-"));
    tempDirs.push(dir);
    return dir;
};

const commit = async (dir: string, name: string, body: string): Promise<void> => {
    await writeFile(join(dir, name), `${body}\n`);
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", body);
};

// A clone one commit ahead of a real (local, bare) origin: a push that has something to send.
const ahead = async (): Promise<{ clone: string; origin: string }> => {
    const source = await temp();
    await sh(source, "init", "-q", "-b", "main");
    await commit(source, "a.txt", "one");
    const origin = await temp();
    await exec("git", ["clone", "-q", "--bare", source, origin]);
    const clone = await temp();
    await exec("git", ["clone", "-q", origin, clone]);
    await sh(clone, "config", "user.name", "t");
    await sh(clone, "config", "user.email", "t@t");
    await commit(clone, "b.txt", "two");
    return { clone, origin };
};

// A real pre-push hook; its stdout/stderr go to the pane, its exit code is git's answer.
const hook = async (clone: string, script: string): Promise<void> => {
    const path = join(clone, ".git", "hooks", "pre-push");
    await mkdir(join(clone, ".git", "hooks"), { recursive: true });
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
};

// The real runner's contract (terminal-run.ts): a session is a FIFO queue, and `onStarted` fires as a command leaves it.
const fakeRunner = (visible: boolean, count: () => void): TerminalRunner => {
    const queues = new Map<string, Promise<unknown>>();
    const execute: TerminalRunner["tryRun"] = async (_session, command, options) => {
        options.signal?.throwIfAborted();
        count();
        options.onStarted?.();
        try {
            const { stdout, stderr } = await exec("bash", ["-c", command], {
                cwd: options.cwd,
                ...(options.signal !== undefined ? { signal: options.signal } : {}),
            });
            return { code: 0, output: stdout + stderr };
        } catch (cause) {
            const failure = cause as { code?: number | string; stdout?: string; stderr?: string };
            if (options.signal?.aborted === true || typeof failure.code !== "number") {
                throw cause;
            }
            return { code: failure.code, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
        }
    };
    return unstubbed<TerminalRunner>("terminalRun", {
        visible,
        tryRun: (session, command, options) => {
            const turn = (queues.get(session) ?? Promise.resolve()).then(() => execute(session, command, options));
            queues.set(
                session,
                turn.catch(() => undefined),
            );
            return turn;
        },
    });
};

interface Fakes {
    readonly services: PushRunDeps;
    // Every away-notification sent, by title: which runs interrupt the owner is worth asserting.
    readonly notified: () => readonly string[];
    // Every feed row appended, by type.
    readonly feed: () => readonly string[];
    // How many commands actually ran, the "one push at a time" claim counts executions.
    readonly runs: () => number;
}

const fakes = (over: { visible?: boolean } = {}): Fakes => {
    const { visible = true } = over;
    let runs = 0;
    const notified: string[] = [];
    const feed: string[] = [];
    const services = unstubbed<Services>("services", {
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {
            notifyIfAway: async (notification) => {
                notified.push(notification.title);
                return { delivered: 1, failed: 0 };
            },
        }),
        terminalRun: fakeRunner(visible, () => {
            runs += 1;
        }),
        activity: unstubbed<Services["activity"]>("activity", {
            append: async (event) => {
                feed.push(event.type);
            },
        }),
        // Read only by the rule runner, to tell a build on the reviewed tree from one outside it; these clones are
        // temp dirs, so every run here is outside.
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
    });
    return { services, notified: () => notified, feed: () => feed, runs: () => runs };
};

const settled = async (runs: ReturnType<typeof createPushRuns>, repo: string): Promise<PushRun> => {
    await waitFor(() => expect(runs.state(repo).status).not.toBe("running"), SETTLES);
    return runs.state(repo);
};

// Guards the race the route's `await` exists for: `start` must not resolve before the run is visible to `state`, or the
// first poll reads `idle` as already settled.
test("start resolves only once the run is visible to state, naming the command git will run", async () => {
    const { clone } = await ahead();
    await hook(clone, "sleep 1");
    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    expect(runs.state("app")).toMatchObject({ status: "running", repo: "app", command: "git push origin main", output: "" });
    await settled(runs, "app");
});

test("a running push names its terminal once the command is in it, and none without the tmux wrapper", async () => {
    const { clone } = await ahead();
    await hook(clone, "sleep 1");
    const visible = fakes();
    const runs = createPushRuns(visible.services, () => {});
    await runs.start("app", clone, {});
    await waitFor(() => expect(runs.state("app").session).toBe(PUSH_SESSION), SETTLES);
    await settled(runs, "app");

    const { clone: other } = await ahead();
    await hook(other, "sleep 1");
    const invisible = fakes({ visible: false });
    const hidden = createPushRuns(invisible.services, () => {});
    await hidden.start("app", other, {});
    expect(hidden.state("app").status).toBe("running");
    const done = await settled(hidden, "app");
    expect(done.session).toBeUndefined();
});

test("a push that goes is passed, reports the repo pushed, and interrupts nobody", async () => {
    const { clone, origin } = await ahead();
    const { services, notified, feed } = fakes();
    const pushed: string[] = [];
    const runs = createPushRuns(services, (repo) => pushed.push(repo));
    await runs.start("app", clone, {});
    const run = await settled(runs, "app");
    expect(run).toMatchObject({ status: "passed", exitCode: 0, repo: "app" });
    expect(run.reason).toBeUndefined();
    expect(run.refusedBy).toBeUndefined();
    expect(pushed).toEqual(["app"]);
    expect(notified()).toEqual([]);
    expect(feed()).toEqual([]);
    expect(await sh(origin, "log", "--format=%s", "-1", "main")).toBe("two");
});

// Of the three refusal kinds, only the hook's says something about the code; the other two are about getting it there.
test("a pre-push hook that says no settles as failed, refused by the hook, with the hook's words in the tail", async () => {
    const { clone, origin } = await ahead();
    await hook(clone, 'echo "verify-push: typecheck failed; the push does not go" >&2; exit 1');
    const { services, notified, feed } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    const run = await settled(runs, "app");
    expect(run).toMatchObject({ status: "failed", exitCode: 1, refusedBy: "hook", reason: `error: failed to push some refs to '${origin}'` });
    expect(run.output).toContain("verify-push: typecheck failed; the push does not go");
    expect(notified()).toEqual(["Push failed"]);
    expect(feed()).toEqual(["git.push_refused"]);
    expect(await sh(origin, "log", "--format=%s", "-1", "main")).toBe("one");
});

test("an origin that has moved on settles as refused by the remote", async () => {
    const { clone, origin } = await ahead();
    // Somebody else's commit lands on the origin first, so the clone's main no longer fast-forwards.
    const other = await temp();
    await exec("git", ["clone", "-q", origin, other]);
    await sh(other, "config", "user.name", "t");
    await sh(other, "config", "user.email", "t@t");
    await commit(other, "c.txt", "three");
    await sh(other, "push", "-q", "origin", "main");

    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    const run = await settled(runs, "app");
    // The ref status line names why, in brackets; git's plain verdict below it only says some refs failed.
    expect(run).toMatchObject({ status: "failed", exitCode: 1, refusedBy: "remote", reason: "! [rejected] main -> main (fetch first)" });
});

// Another writer's commit on the origin, so the clone's main no longer fast-forwards onto it.
const remoteGains = async (origin: string, name: string, body: string): Promise<void> => {
    const other = await temp();
    await exec("git", ["clone", "-q", origin, other]);
    await sh(other, "config", "user.name", "t");
    await sh(other, "config", "user.email", "t@t");
    await commit(other, name, body);
    await sh(other, "push", "-q", "origin", "main");
};

// Bringing the remote's commits in as the daemon does (remote/follow-origin.ts), over the workspace that holds `clone`.
const catchUpIn = (clone: string, over: Partial<OriginFollowDeps> = {}): CatchUp => {
    const { services } = fakes();
    const follow = createOriginFollow({
        workspace: { root: dirname(clone) },
        enabled: async () => false,
        mainTreeBusy: () => false,
        agentWorktrees: { withRepoLock: (_repo, task) => task(), repoBusy: () => false },
        history: { snapshot: async () => undefined, notifyUserWrite: () => undefined },
        logger: services.logger,
        ...over,
    });
    return (_repo, branch) => follow.catchUp(basename(clone), branch);
};

/* A PUSH THAT MEETS A REMOTE THAT MOVED ON (2026-12-24: a pull request merged while 30 commits were going out). */
describe("a pressed push the remote refuses for having newer commits", () => {
    const PRESSED = { sentBy: "push" } as const;

    test("brings them in and goes again as one run, telling nobody it was ever refused", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c.txt", "three");
        const { services, notified, feed, runs: count } = fakes();
        const settledRuns: PushRun[] = [];
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone));
        runs.onSettled((run) => settledRuns.push(run));
        await runs.start("app", clone, PRESSED);
        const run = await settled(runs, "app");

        expect(run).toMatchObject({ status: "passed", broughtIn: 1 });
        expect({ reason: run.reason, refusedBy: run.refusedBy, stoppedBy: run.stoppedBy }).toEqual({ reason: undefined, refusedBy: undefined, stoppedBy: undefined });
        // Both sides' work is on the remote, and here.
        expect(await sh(origin, "ls-tree", "--name-only", "main")).toBe("a.txt\nb.txt\nc.txt");
        expect(await sh(clone, "rev-parse", "HEAD")).toBe(await sh(origin, "rev-parse", "main"));
        expect(count()).toBe(2);
        expect(settledRuns).toHaveLength(1);
        expect(notified()).toEqual([]);
        expect(feed()).toEqual([]);
    });

    test("is out of its terminal while the commits come in, and still one push going", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c.txt", "three");
        const { services } = fakes();
        const runs = createPushRuns(services);
        const bring = catchUpIn(clone);
        let during: PushRun | undefined;
        runs.catchUpWith(async (repo, branch) => {
            during = runs.state("app");
            return bring(repo, branch);
        });
        await runs.start("app", clone, PRESSED);
        await settled(runs, "app");
        expect(during).toMatchObject({ status: "running", command: "git push origin main" });
        expect(during?.session).toBeUndefined();
    });

    test("stops at a clash, naming the files, with nothing changed here", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "b.txt", "theirs");
        const head = await sh(clone, "rev-parse", "HEAD");
        const { services, notified, runs: count } = fakes();
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone));
        await runs.start("app", clone, PRESSED);
        const run = await settled(runs, "app");
        expect(run).toMatchObject({
            status: "failed",
            refusedBy: "remote",
            reason: "the remote has changes that clash with yours in b.txt",
            stoppedBy: { kind: "clash", paths: ["b.txt"] },
        });
        expect(run.broughtIn).toBeUndefined();
        expect(count()).toBe(1);
        expect(notified()).toEqual(["Push failed"]);
        expect(await sh(clone, "rev-parse", "HEAD")).toBe(head);
        expect(await sh(clone, "status", "--porcelain")).toBe("");
    });

    test("stops at uncommitted work the commits would overwrite, and leaves it as it was", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "a.txt", "theirs");
        await writeFile(join(clone, "a.txt"), "half-written\n");
        const { services } = fakes();
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone));
        await runs.start("app", clone, PRESSED);
        expect(await settled(runs, "app")).toMatchObject({ status: "failed", refusedBy: "remote", stoppedBy: { kind: "uncommitted", paths: ["a.txt"] } });
        expect(await readFile(join(clone, "a.txt"), "utf8")).toBe("half-written\n");
    });

    test("is refused as git said it while an agent works in the main tree, whose files must not move", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c.txt", "three");
        const { services } = fakes();
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone, { mainTreeBusy: () => true }));
        await runs.start("app", clone, PRESSED);
        const run = await settled(runs, "app");
        expect(run).toMatchObject({ status: "failed", refusedBy: "remote", reason: "! [rejected] main -> main (fetch first)" });
        expect(run.stoppedBy).toBeUndefined();
    });

    // The History tab pushes any branch; bringing up the one checked out would move files for a push of another.
    test("moves nothing for a push of a branch that is not checked out", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c.txt", "three");
        await sh(clone, "switch", "-q", "-c", "elsewhere", "--track", "origin/main");
        const head = await sh(clone, "rev-parse", "HEAD");
        const { services } = fakes();
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone));
        await runs.start("app", clone, { ...PRESSED, branch: "main" });
        expect(await settled(runs, "app")).toMatchObject({ status: "failed", refusedBy: "remote", reason: "! [rejected] main -> main (fetch first)" });
        expect(await sh(clone, "rev-parse", "HEAD")).toBe(head);
    });

    test("gives up on a remote that moves again every time, rather than chase it", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c0.txt", "first");
        const { services, runs: count } = fakes();
        const runs = createPushRuns(services);
        const bring = catchUpIn(clone);
        let moves = 0;
        runs.catchUpWith(async (repo, branch) => {
            const outcome = await bring(repo, branch);
            moves += 1;
            await remoteGains(origin, `c${moves}.txt`, `again ${moves}`);
            return outcome;
        });
        await runs.start("app", clone, PRESSED);
        expect(await settled(runs, "app")).toMatchObject({ status: "failed", refusedBy: "remote", broughtIn: 2 });
        expect(count()).toBe(3);
    });

    test("runs the pre-push hook over what came in, and a hook that refuses it is the hook's refusal", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "c.txt", "three");
        await hook(clone, 'test ! -f c.txt || { echo "c.txt breaks the build" >&2; exit 1; }');
        const { services } = fakes();
        const runs = createPushRuns(services);
        runs.catchUpWith(catchUpIn(clone));
        await runs.start("app", clone, PRESSED);
        expect(await settled(runs, "app")).toMatchObject({ status: "failed", refusedBy: "hook", broughtIn: 1 });
    });

    test("stopped by hand while the commits come in, is cancelled and never goes", async () => {
        const { clone, origin } = await ahead();
        await remoteGains(origin, "b.txt", "theirs");
        const { services, notified, runs: count } = fakes();
        const runs = createPushRuns(services);
        const bring = catchUpIn(clone);
        runs.catchUpWith(async (repo, branch) => {
            runs.cancel("app");
            return bring(repo, branch);
        });
        await runs.start("app", clone, PRESSED);
        expect((await settled(runs, "app")).status).toBe("cancelled");
        expect(count()).toBe(1);
        expect(notified()).toEqual([]);
    });

    test("is not what backing up by itself or a review branch does: those settle refused", async () => {
        const catches = jest.fn(async () => ({ status: "current", ahead: 1 }) as const);
        for (const options of [{ sentBy: "backup" as const }, { ...PRESSED, onto: "intentic/main" }]) {
            const { clone, origin } = await ahead();
            await sh(origin, "branch", "intentic/main", "main");
            await remoteGains(origin, "c.txt", "three");
            await sh(origin, "branch", "-f", "intentic/main", "main");
            const { services } = fakes();
            const runs = createPushRuns(services);
            runs.catchUpWith(catches);
            await runs.start("app", clone, options);
            expect(await settled(runs, "app")).toMatchObject({ status: "failed", refusedBy: "remote" });
        }
        expect(catches).not.toHaveBeenCalled();
    });
});

test("a remote that is not a repository settles as refused by the transport", async () => {
    const { clone } = await ahead();
    const nowhere = join(await temp(), "does-not-exist.git");
    await sh(clone, "remote", "set-url", "origin", nowhere);
    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    const run = await settled(runs, "app");
    expect(run).toMatchObject({ status: "failed", exitCode: 128, refusedBy: "transport", reason: "fatal: Could not read from remote repository." });
});

test("a repo with no remote is an error that ran nothing, with the situation as its reason", async () => {
    const lonely = await temp();
    await sh(lonely, "init", "-q", "-b", "main");
    await commit(lonely, "a.txt", "one");
    const { services, runs: count, notified } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", lonely, {});
    expect(runs.state("app")).toMatchObject({ status: "error", repo: "app", reason: "no remote configured", output: "" });
    expect(count()).toBe(0);
    // Still notified even though nothing ran: the owner asked for a push that went nowhere.
    expect(notified()).toEqual(["Push couldn't run"]);
});

test("a second start for a repo already going starts nothing", async () => {
    const { clone } = await ahead();
    await hook(clone, "sleep 1");
    const { services, runs: count } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    await runs.start("app", clone, {});
    await settled(runs, "app");
    expect(count()).toBe(1);
});

test("two repos take turns in the one terminal window", async () => {
    const first = await ahead();
    const second = await ahead();
    await hook(first.clone, "sleep 1");
    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("one", first.clone, {});
    await runs.start("two", second.clone, {});
    // The second push is queued behind the first and has no session until it actually starts.
    await waitFor(() => expect(runs.state("one").session).toBe(PUSH_SESSION), SETTLES);
    expect(runs.state("two")).toMatchObject({ status: "running" });
    expect(runs.state("two").session).toBeUndefined();
    const one = await settled(runs, "one");
    const two = await settled(runs, "two");
    expect(one.status).toBe("passed");
    expect(two.status).toBe("passed");
    expect(two.session).toBe(PUSH_SESSION);
});

test("a push queued behind another repo's has its whole ceiling to run in", async () => {
    const first = await ahead();
    const second = await ahead();
    await hook(first.clone, "sleep 1.2");
    await hook(second.clone, "sleep 1.2");
    const { services } = fakes();
    const runs = createPushRuns(services, () => {}, undefined, { timeoutMs: 2_000 });
    await runs.start("one", first.clone, {});
    await runs.start("two", second.clone, {});
    expect((await settled(runs, "one")).status).toBe("passed");
    // Past the ceiling counted from the press, well inside it counted from its own start.
    expect(await settled(runs, "two")).toMatchObject({ status: "passed", session: PUSH_SESSION });
}, 15_000);

test("a cancelled push is cancelled, not failed, and nobody is notified", async () => {
    const { clone, origin } = await ahead();
    await hook(clone, "sleep 30");
    const { services, notified } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, {});
    await waitFor(() => expect(runs.state("app").session).toBe(PUSH_SESSION), SETTLES);
    runs.cancel("app");
    const run = await settled(runs, "app");
    expect(run.status).toBe("cancelled");
    expect(run.refusedBy).toBeUndefined();
    expect(notified()).toEqual([]);
    expect(await sh(origin, "log", "--format=%s", "-1", "main")).toBe("one");
});

test("a push that outruns its ceiling is failed and timedOut, with no refusal to read", async () => {
    const { clone } = await ahead();
    await hook(clone, "sleep 30");
    const { services, notified } = fakes();
    const runs = createPushRuns(services, () => {}, undefined, { timeoutMs: 500 });
    await runs.start("app", clone, {});
    const run = await settled(runs, "app");
    expect(run).toMatchObject({ status: "failed", timedOut: true });
    expect(run.refusedBy).toBeUndefined();
    expect(run.reason).toBeUndefined();
    expect(notified()).toEqual(["Push timed out"]);
});

test("a repo nothing has been started for is idle", () => {
    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    expect(runs.state("app")).toEqual({ status: "idle", repo: "app", command: "", output: "" });
});

// The back-up rule's ask (conversations/land/settle/push-landed.ts): a commit made while a push runs may be one that push never
// read, so `again` owes the repo one more push after it, and several asks fold into that one.
test("a start asked again while one runs pushes once more after it, and every settle is heard", async () => {
    const { clone, origin } = await ahead();
    await hook(clone, "sleep 1");
    const { services, runs: executed } = fakes();
    const runs = createPushRuns(services);
    const heard: string[] = [];
    runs.onSettled((run) => heard.push(run.status));
    await runs.start("app", clone, {});
    await commit(clone, "c.txt", "three");
    await runs.start("app", clone, { again: true });
    await runs.start("app", clone, { again: true });
    await waitFor(() => expect(heard).toEqual(["passed", "passed"]), SETTLES);
    expect(executed()).toBe(2);
    expect(await sh(origin, "log", "--format=%s", "-1", "main")).toBe("three");
});

test("a cancel drops the push owed after the running one", async () => {
    const { clone } = await ahead();
    await hook(clone, "sleep 2");
    const { services, runs: executed } = fakes();
    const runs = createPushRuns(services);
    const heard: string[] = [];
    runs.onSettled((run) => heard.push(run.status));
    await runs.start("app", clone, {});
    await runs.start("app", clone, { again: true });
    await waitFor(() => expect(runs.state("app").session).toBe(PUSH_SESSION), SETTLES);
    runs.cancel("app");
    await waitFor(() => expect(heard).toEqual(["cancelled"]), SETTLES);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(heard).toEqual(["cancelled"]);
    expect(executed()).toBe(1);
});

// What the `pushes` route reads (every-push.ts): each repository's last run, kept past its end, saying what sent it.
test("every repository's last run is held past its end, with what sent it", async () => {
    const { clone } = await ahead();
    // Held until both are seen going: on a busy machine the refusal could otherwise come before the second push starts.
    await hook(clone, "while [ ! -e .git/go ]; do sleep 0.02; done; echo 'tests failed' >&2; exit 1");
    const { clone: other } = await ahead();
    const { services } = fakes();
    const runs = createPushRuns(services, () => {});
    await runs.start("app", clone, { sentBy: "push" });
    await runs.start("lib", other, { sentBy: "backup" });
    expect(runs.held().map((run) => [run.repo, run.status, run.sentBy])).toEqual([
        ["app", "running", "push"],
        ["lib", "running", "backup"],
    ]);
    await writeFile(join(clone, ".git", "go"), "");
    await settled(runs, "app");
    await settled(runs, "lib");
    expect(runs.held().map((run) => [run.repo, run.status, run.sentBy])).toEqual([
        ["app", "failed", "push"],
        ["lib", "passed", "backup"],
    ]);
});
