import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { BackupDestination, PullRequestRef, RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import type { TerminalRunner } from "../../../terminal/terminal-run.js";
import { createPushRuns } from "../../ops/push-run.js";
import { fetchTracked, followTracked } from "../follow-upstream.js";
import type { PullRequestAsk } from "./backup-review.js";
import { type Backup, createBackup } from "./backup-status.js";

// The pull-request destination over real git: a local bare origin standing for the host, a clone for the main tree and
// another for the host's own merges, real push runs (their terminal faked as in backup-status.integration.test.ts), and
// a stand-in for the host's API that records what it is asked. What is decided here: the review branch is what is
// pushed, only ever fast-forwarded, created again after the host deleted it, and the rounds after a merge on the host
// (a merge commit or a squash) come back clean; and a hands-off sandbox switches to it by itself on a protected branch.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const made: string[] = [];
const engines: Backup[] = [];
afterEach(async () => {
    for (const backup of engines.splice(0)) {
        backup.stop();
    }
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-review-"));
    made.push(dir);
    return dir;
};

const ident = ["-c", "user.name=t", "-c", "user.email=t@t"];

const commit = async (dir: string, name: string, body: string): Promise<string> => {
    await writeFile(join(dir, name), `${body}\n`);
    await sh(dir, "add", "-A");
    await sh(dir, ...ident, "commit", "-q", "-m", body);
    return sh(dir, "rev-parse", "HEAD");
};

// The main tree's clone of a bare origin, and the host's own working copy where pull requests are merged.
const workspace = async (): Promise<{ main: string; origin: string; host: string }> => {
    const source = await temp();
    await sh(source, "init", "-q", "-b", "main");
    await commit(source, "a.txt", "one");
    const origin = await temp();
    await exec("git", ["clone", "-q", "--bare", source, origin]);
    const main = await temp();
    await exec("git", ["clone", "-q", origin, main]);
    const host = await temp();
    await exec("git", ["clone", "-q", origin, host]);
    return { main, origin, host };
};

// The real runner's contract (terminal-run.ts) without tmux: the command runs in bash, its output is the pane's.
const bashRunner = (): TerminalRunner =>
    unstubbed<TerminalRunner>("terminalRun", {
        visible: false,
        tryRun: async (_session, command, options) => {
            options.onStarted?.();
            try {
                const { stdout, stderr } = await exec("bash", ["-c", command], { cwd: options.cwd });
                return { code: 0, output: stdout + stderr };
            } catch (cause) {
                // SAFETY: execFile rejects with its Error carrying the child's exit code and both streams.
                const failure = cause as { code?: number; stdout?: string; stderr?: string };
                return { code: failure.code ?? 1, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
            }
        },
    });

interface Harness {
    readonly backup: Backup;
    readonly feed: string[];
    // Every push that settled: its command and how it ended.
    readonly pushes: { readonly command: string; readonly status: string }[];
    // What the host's API was asked to open.
    readonly asked: PullRequestAsk[];
    readonly destination: () => BackupDestination;
    // A person's own save of the destination on the Agent tab.
    readonly choose: (destination: BackupDestination) => void;
    readonly moved: () => void;
    readonly repo: () => Promise<RepoBackup>;
}

interface HarnessOptions {
    readonly mode: "hands-on" | "hands-off";
    readonly destination: BackupDestination;
}

const harness = (main: string, start: HarnessOptions): Harness => {
    let destination = start.destination;
    let heard: ((repos: readonly string[]) => void) | undefined;
    let settingsHeard: (() => void) | undefined;
    const feed: string[] = [];
    const pushes: { command: string; status: string }[] = [];
    const asked: PullRequestAsk[] = [];
    const logger = unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} });
    const runs = createPushRuns(
        unstubbed<Services>("services", {
            logger,
            terminalRun: bashRunner(),
            pushSender: unstubbed<Services["pushSender"]>("pushSender", { notifyIfAway: async () => ({ delivered: 0, failed: 0 }) }),
            activity: unstubbed<Services["activity"]>("activity", { append: async () => {} }),
            workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        }),
    );
    runs.onSettled((run) => void pushes.push({ command: run.command, status: run.status }));
    const backup = createBackup({
        workspace: { root: main },
        mainDir: () => main,
        repos: async () => ["site"],
        settings: async () => SandboxSettingsSchema.parse({ mode: start.mode, backupDestination: destination }),
        pushRuns: runs,
        activity: unstubbed<Services["activity"]>("activity", {
            append: async (event) => {
                feed.push(event.content ?? "");
            },
        }),
        logger,
        refs: (listener) => {
            heard = listener;
            return () => {
                heard = undefined;
            };
        },
        settingsChanges: (listener) => {
            settingsHeard = listener;
            return () => {
                settingsHeard = undefined;
            };
        },
        // The host's API: one pull request per review branch, numbered as they come, found again while open.
        pullRequests: async (ask) => {
            asked.push(ask);
            const ref: PullRequestRef = { url: `https://host.test/site/pull/${asked.length}`, number: asked.length, branch: ask.branch, base: ask.base, opened: true };
            return ref;
        },
        // The settings store's write, which its change listener hears as the daemon's does (settings-store.ts onSet).
        setDestination: async (next) => {
            destination = next;
            settingsHeard?.();
        },
        publish: () => {},
        // Quiet in a blink; the boot's look and the backoff never come within a test.
        timing: { quietMs: 50, warmupMs: 3_600_000, backoffFloorMs: 3_600_000, backoffCapMs: 3_600_000 },
    });
    backup.start();
    engines.push(backup);
    return {
        backup,
        feed,
        pushes,
        asked,
        destination: () => destination,
        choose: (next) => {
            destination = next;
            settingsHeard?.();
        },
        moved: () => heard?.(["site"]),
        repo: async () => {
            const [entry] = (await backup.status()).repos;
            if (entry === undefined) {
                throw new Error("no repository in the status");
            }
            return entry;
        },
    };
};

const remoteHead = async (origin: string, branch: string): Promise<string | undefined> => {
    try {
        return await sh(origin, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    } catch {
        // allow(silent-catch): `--verify --quiet` fails exactly when the branch is not there.
        return undefined;
    }
};

// Long enough for a quiet wait and a push to have happened if either were going to.
const pause = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// A commit in the main tree, heard by the engine, sent once quiet, and the status settled on it.
const save = async (h: Harness, main: string, origin: string, name: string, body: string): Promise<string> => {
    const head = await commit(main, name, body);
    h.moved();
    await waitFor(async () => expect(await remoteHead(origin, "intentic/main")).toBe(head), SETTLES);
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", ahead: 0 }), SETTLES);
    return head;
};

// One round of following the remote, as follow-origin.ts runs it, told to the engine.
const follow = async (h: Harness, main: string): Promise<string> => {
    expect(await fetchTracked(main, "origin")).toEqual({ ok: true });
    const outcome = await followTracked(main, { branch: "main", upstream: "origin/main", remote: "origin" }, { author: { name: "t", email: "t@t" } });
    h.backup.followed([{ repo: "site", outcome }]);
    return outcome.status;
};

// The host merging the review branch into main, as a merge commit or a squash, and deleting the review branch after
// when asked to (GitHub's "automatically delete head branches").
const mergeOnHost = async (host: string, how: "merge-commit" | "squash", deleteBranch: boolean): Promise<void> => {
    await sh(host, "fetch", "-q", "origin");
    await sh(host, "checkout", "-q", "main");
    await sh(host, "reset", "-q", "--hard", "origin/main");
    if (how === "merge-commit") {
        await sh(host, ...ident, "merge", "-q", "--no-ff", "-m", "Merge pull request #1 from intentic/main", "origin/intentic/main");
    } else {
        await sh(host, "merge", "-q", "--squash", "origin/intentic/main");
        await sh(host, ...ident, "commit", "-q", "-m", "Squashed pull request #1");
    }
    await sh(host, "push", "-q", "origin", "main");
    if (deleteBranch) {
        await sh(host, "push", "-q", "origin", "--delete", "intentic/main");
    }
};

test("a commit goes onto the review branch, never the tracked one, and its pull request is opened", async () => {
    const { main, origin } = await workspace();
    const tracked = await remoteHead(origin, "main");
    const h = harness(main, { mode: "hands-off", destination: "pull-request" });
    const first = await save(h, main, origin, "b.txt", "Add the pricing page");

    expect(await remoteHead(origin, "main")).toBe(tracked);
    expect(h.pushes).toEqual([{ command: "git push origin main:refs/heads/intentic/main", status: "passed" }]);
    // The branch keeps tracking what it tracked.
    expect(await sh(main, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
    await waitFor(async () =>
        expect(await h.repo()).toMatchObject({
            destination: "pull-request",
            upstream: "origin/main",
            pullRequest: { url: "https://host.test/site/pull/1", number: 1, branch: "intentic/main", base: "main", opened: true },
        }),
    );
    expect(h.asked[0]).toMatchObject({ branch: "intentic/main", base: "main", title: "Add the pricing page", remoteUrl: origin });

    // The next one fast-forwards it: no force anywhere, so it builds on the first.
    const second = await save(h, main, origin, "c.txt", "Fix the footer");
    expect(await sh(origin, "rev-parse", `${second}~1`)).toBe(first);
    expect(h.pushes.map((push) => push.status)).toEqual(["passed", "passed"]);
    await waitFor(() => expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer (and more)" }));
});

test("a review branch the host deleted is created again by the next push", async () => {
    const { main, origin } = await workspace();
    const h = harness(main, { mode: "hands-off", destination: "pull-request" });
    await save(h, main, origin, "b.txt", "Add the pricing page");
    // Deleted on the host; this checkout's remote-tracking ref still names it until a fetch prunes it.
    await sh(origin, "update-ref", "-d", "refs/heads/intentic/main");
    expect(await remoteHead(origin, "intentic/main")).toBeUndefined();

    const again = await save(h, main, origin, "c.txt", "Fix the footer");
    expect(await remoteHead(origin, "intentic/main")).toBe(again);
    expect((await h.repo()).problem).toBeUndefined();
    expect(h.pushes.map((push) => push.status)).toEqual(["passed", "passed"]);
});

test("merged with a merge commit and the branch deleted: following brings it back, and the next commit goes as a new pull request", async () => {
    const { main, origin, host } = await workspace();
    const h = harness(main, { mode: "hands-off", destination: "pull-request" });
    await save(h, main, origin, "b.txt", "Add the pricing page");
    await waitFor(async () => expect((await h.repo()).pullRequest?.number).toBe(1));

    await mergeOnHost(host, "merge-commit", true);
    expect(await follow(h, main)).toBe("fast-forwarded");
    // Everything saved here is on the tracked branch now: nothing to send, and no pull request left to show.
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", ahead: 0, behind: 0 }), SETTLES);
    await waitFor(async () => expect((await h.repo()).pullRequest).toBeUndefined(), SETTLES);
    await pause();
    expect(h.pushes).toHaveLength(1);

    const next = await save(h, main, origin, "c.txt", "Fix the footer");
    expect(await remoteHead(origin, "intentic/main")).toBe(next);
    expect((await h.repo()).problem).toBeUndefined();
    await waitFor(async () => expect((await h.repo()).pullRequest?.number).toBe(2), SETTLES);
    expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer" });
    expect(h.pushes.map((push) => push.status)).toEqual(["passed", "passed"]);
});

test("squash-merged with the branch kept: following merges it in, and the review branch fast-forwards again", async () => {
    const { main, origin, host } = await workspace();
    const h = harness(main, { mode: "hands-off", destination: "pull-request" });
    const first = await save(h, main, origin, "b.txt", "Add the pricing page");

    await mergeOnHost(host, "squash", false);
    expect(await follow(h, main)).toBe("merged");
    // The merge that brought the squash in goes onto the review branch as a fast-forward of what it had.
    const merged = await sh(main, "rev-parse", "HEAD");
    await waitFor(async () => expect(await remoteHead(origin, "intentic/main")).toBe(merged), SETTLES);
    expect(await sh(main, "merge-base", "--is-ancestor", first, merged)).toBe("");
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", ahead: 0, behind: 0 }), SETTLES);
    // Its files are what the tracked branch has: nothing to review, no pull request.
    await waitFor(async () => expect((await h.repo()).pullRequest).toBeUndefined(), SETTLES);
    expect(h.asked).toHaveLength(1);

    const next = await save(h, main, origin, "c.txt", "Fix the footer");
    expect(await sh(origin, "rev-parse", `${next}~1`)).toBe(merged);
    expect((await h.repo()).problem).toBeUndefined();
    // Only what came after the squash is listed.
    await waitFor(() => expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer" }), SETTLES);
    expect(h.pushes.map((push) => push.status)).toEqual(["passed", "passed", "passed"]);
});

test("a clash with the tracked branch stands even with everything on the review branch, and is told once", async () => {
    const { main, origin, host } = await workspace();
    const h = harness(main, { mode: "hands-off", destination: "pull-request" });
    await save(h, main, origin, "b.txt", "Add the pricing page");
    // Somebody else changes the same file on the tracked branch.
    await commit(host, "b.txt", "Their pricing page");
    await sh(host, "push", "-q", "origin", "main");

    expect(await follow(h, main)).toBe("conflicted");
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "remote-clash", paths: ["b.txt"] }), SETTLES);
    expect(await follow(h, main)).toBe("conflicted");
    await pause();
    expect(await h.repo()).toMatchObject({ state: "problem", ahead: 0, problem: { kind: "remote-clash" } });
    expect(h.feed).toEqual(["site: the remote has changes that clash with yours in b.txt"]);
});

// The host refusing every push to main the way GitHub words a protected branch.
const protectMain = async (origin: string): Promise<void> => {
    const hook = join(origin, "hooks", "pre-receive");
    await writeFile(
        hook,
        [
            "#!/bin/sh",
            "while read old new ref; do",
            '  if [ "$ref" = "refs/heads/main" ]; then',
            '    echo "error: GH006: Protected branch update failed for refs/heads/main." >&2',
            '    echo "error: Changes must be made through a pull request." >&2',
            "    exit 1",
            "  fi",
            "done",
            "",
        ].join("\n"),
    );
    await chmod(hook, 0o755);
};

test("hands-off, a protected branch switches backups to a pull request by itself, says so once, and sends at once", async () => {
    const { main, origin } = await workspace();
    await protectMain(origin);
    const tracked = await remoteHead(origin, "main");
    const h = harness(main, { mode: "hands-off", destination: "branch" });
    const head = await commit(main, "b.txt", "Add the pricing page");
    h.moved();

    await waitFor(() => expect(h.destination()).toBe("pull-request"), SETTLES);
    await waitFor(async () => expect(await remoteHead(origin, "intentic/main")).toBe(head), SETTLES);
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", destination: "pull-request" }), SETTLES);
    expect((await h.repo()).problem).toBeUndefined();
    expect(await remoteHead(origin, "main")).toBe(tracked);
    expect(h.feed).toEqual(["site only takes changes after someone reviews them, so backups are now sent for review"]);
    expect(h.pushes.map((push) => [push.command, push.status])).toEqual([
        ["git push origin main", "failed"],
        ["git push origin main:refs/heads/intentic/main", "passed"],
    ]);
});

test("hands-off switches once: switched back by a person, the next refusal stands as a problem", async () => {
    const { main, origin } = await workspace();
    await protectMain(origin);
    const h = harness(main, { mode: "hands-off", destination: "branch" });
    await commit(main, "b.txt", "Add the pricing page");
    h.moved();
    await waitFor(() => expect(h.destination()).toBe("pull-request"), SETTLES);
    await waitFor(async () => expect((await h.repo()).state).toBe("backed-up"), SETTLES);

    // A person switches it back on the Agent tab.
    h.choose("branch");
    await commit(main, "c.txt", "Fix the footer");
    h.moved();
    await waitFor(async () => expect((await h.repo()).problem?.kind).toBe("protected"), SETTLES);
    await pause();
    expect(h.destination()).toBe("branch");
    expect(h.feed).toHaveLength(1);
});

test("hands-on never switches by itself: a protected branch is a problem the person decides on", async () => {
    const { main, origin } = await workspace();
    await protectMain(origin);
    const h = harness(main, { mode: "hands-on", destination: "branch" });
    await commit(main, "b.txt", "Add the pricing page");
    await h.backup.now();
    await waitFor(async () => expect((await h.repo()).problem?.kind).toBe("protected"), SETTLES);
    await pause();
    expect(h.destination()).toBe("branch");
    expect(await remoteHead(origin, "intentic/main")).toBeUndefined();
    expect(h.feed).toEqual([]);
});
