import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { BackupGateContext } from "./backup-send.js";
import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import type { TerminalRunner } from "../../../terminal/terminal-run.js";
import type { CatchUp } from "../../ops/push-catch-up.js";
import { createPushRuns } from "../../ops/push-run.js";
import { type Backup, type BackupProblemEvent, createBackup } from "./backup-status.js";
import { fetchTracked, followTracked } from "../follow-upstream.js";

// The backup engine over real git: a real (local, bare) origin, a clone standing for the main tree, another clone for the
// other writer, and real push runs whose terminal is faked as in git/ops/push-run.integration.test.ts. What is decided
// here is when the engine sends, what a refusal becomes, and what clears it.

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
    const dir = await mkdtemp(join(tmpdir(), "intentic-backup-"));
    made.push(dir);
    return dir;
};

const commit = async (dir: string, name: string, body: string): Promise<string> => {
    await writeFile(join(dir, name), `${body}\n`);
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", body);
    return sh(dir, "rev-parse", "HEAD");
};

// The main tree's clone of a bare origin, and another writer's.
const workspace = async (): Promise<{ main: string; origin: string; other: string }> => {
    const source = await temp();
    await sh(source, "init", "-q", "-b", "main");
    await commit(source, "a.txt", "one");
    const origin = await temp();
    await exec("git", ["clone", "-q", "--bare", source, origin]);
    const main = await temp();
    await exec("git", ["clone", "-q", origin, main]);
    const other = await temp();
    await exec("git", ["clone", "-q", origin, other]);
    return { main, origin, other };
};

const hook = async (dir: string, script: string): Promise<void> => {
    await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    const path = join(dir, ".git", "hooks", "pre-push");
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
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
    readonly told: BackupProblemEvent[];
    readonly feed: string[];
    readonly saved: (readonly string[])[];
    readonly pushes: () => number;
    // The ref watch saying the main tree's refs moved.
    readonly moved: () => void;
    readonly setMode: (mode: "hands-on" | "hands-off") => void;
    // The Push button, and what following the remote answers a push refused for its newer commits.
    readonly press: () => Promise<void>;
    readonly catchUpWith: (catchUp: CatchUp) => void;
    readonly repo: () => Promise<RepoBackup>;
}

const harness = (main: string, start: "hands-on" | "hands-off"): Harness => {
    let mode = start;
    let heard: ((repos: readonly string[]) => void) | undefined;
    let pushes = 0;
    const told: BackupProblemEvent[] = [];
    const feed: string[] = [];
    const saved: (readonly string[])[] = [];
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
    runs.onSettled(() => {
        pushes += 1;
    });
    const backup = createBackup({
        workspace: { root: main },
        mainDir: () => main,
        repos: async () => ["app"],
        settings: async () => SandboxSettingsSchema.parse({ mode }),
        pushRuns: runs,
        activity: unstubbed<Services["activity"]>("activity", {
            append: async (event) => {
                feed.push(event.content ?? "");
            },
        }),
        logger,
        save: async (repos) => {
            saved.push(repos);
            return [];
        },
        refs: (listener) => {
            heard = listener;
            return () => {
                heard = undefined;
            };
        },
        publish: () => {},
        // Quiet in a blink; the boot's look and the backoff never come within a test.
        timing: { quietMs: 50, warmupMs: 3_600_000, backoffFloorMs: 3_600_000, backoffCapMs: 3_600_000 },
    });
    backup.onProblem((event) => told.push(event));
    backup.start();
    engines.push(backup);
    return {
        backup,
        told,
        feed,
        saved,
        pushes: () => pushes,
        moved: () => heard?.(["app"]),
        setMode: (next) => {
            mode = next;
        },
        press: () => runs.start("app", main, { sentBy: "push" }),
        catchUpWith: runs.catchUpWith,
        repo: async () => {
            const [entry] = (await backup.status()).repos;
            if (entry === undefined) {
                throw new Error("no repository in the status");
            }
            return entry;
        },
    };
};

const remoteHead = (origin: string, branch = "main"): Promise<string> => sh(origin, "rev-parse", `refs/heads/${branch}`);

// Long enough for a quiet wait and a push to have happened if either were going to.
const pause = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("hands-off, a commit goes once the repository is quiet, and the status reads backed up", async () => {
    const { main, origin } = await workspace();
    const h = harness(main, "hands-off");
    const head = await commit(main, "b.txt", "mine");
    expect(await h.repo()).toMatchObject({ state: "waiting", branch: "main", remote: "origin", upstream: "origin/main", head, ahead: 1 });

    h.moved();
    h.moved();
    await waitFor(async () => expect(await remoteHead(origin)).toBe(head), SETTLES);
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", ahead: 0, lastBackedUpAt: expect.any(Number) }), SETTLES);
    expect(h.pushes()).toBe(1);
    expect(h.told).toEqual([]);
});

test("hands-on, nothing goes by itself: the branch reads manual until Back up now saves and sends it", async () => {
    const { main, origin } = await workspace();
    const h = harness(main, "hands-on");
    const before = await remoteHead(origin);
    const head = await commit(main, "b.txt", "mine");
    h.moved();
    await pause();
    expect(await remoteHead(origin)).toBe(before);
    expect(await h.repo()).toMatchObject({ state: "manual", ahead: 1 });

    const answer = await h.backup.now();
    expect(answer.repos[0]?.state).toBe("waiting");
    await waitFor(async () => expect(await remoteHead(origin)).toBe(head), SETTLES);
    expect(h.saved).toEqual([["app"]]);
});

test("a branch with a remote and no upstream is published hands-off, and read as not published hands-on", async () => {
    const { main, origin } = await workspace();
    const h = harness(main, "hands-on");
    await sh(main, "checkout", "-q", "-b", "feature");
    const head = await commit(main, "b.txt", "mine");
    h.moved();
    await pause();
    expect(await h.repo()).toMatchObject({ state: "not-published", branch: "feature", remote: "origin" });
    expect(h.pushes()).toBe(0);

    h.setMode("hands-off");
    h.moved();
    await waitFor(async () => expect(await remoteHead(origin, "feature")).toBe(head), SETTLES);
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up", upstream: "origin/feature" }), SETTLES);
});

test("a remote that moved on is a problem until following it merges, which sends at once", async () => {
    const { main, origin, other } = await workspace();
    await commit(other, "c.txt", "theirs");
    await sh(other, "push", "-q", "origin", "main");
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    h.moved();
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "remote-ahead", command: "git push origin main" }), SETTLES);
    expect(h.told.map((event) => [event.problem.kind, event.retries])).toEqual([["remote-ahead", true]]);

    // One round of following the remote, as follow-origin.ts runs it.
    const tracked = { branch: "main", upstream: "origin/main", remote: "origin" };
    expect(await fetchTracked(main, "origin")).toEqual({ ok: true });
    const outcome = await followTracked(main, tracked, { author: { name: "t", email: "t@t" } });
    expect(outcome.status).toBe("merged");
    h.backup.followed([{ repo: "app", outcome }]);

    const merged = await sh(main, "rev-parse", "HEAD");
    await waitFor(async () => expect(await remoteHead(origin)).toBe(merged), SETTLES);
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "backed-up" }), SETTLES);
    expect((await h.repo()).problem).toBeUndefined();
});

test("a hook's refusal holds until a new commit; met again it keeps its since and is told once; a press sends it", async () => {
    const { main, origin } = await workspace();
    await hook(main, "echo 'lint: 1 problem' >&2\nexit 1");
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    h.moved();
    await waitFor(async () => expect((await h.repo()).problem?.kind).toBe("hook"), SETTLES);
    const first = (await h.repo()).problem;
    expect(first?.output).toContain("lint: 1 problem");

    // Nothing changed: the quiet wait runs out and nothing is sent.
    h.moved();
    await pause();
    expect(h.pushes()).toBe(1);

    await commit(main, "b.txt", "mine again");
    h.moved();
    await waitFor(() => expect(h.pushes()).toBe(2), SETTLES);
    await waitFor(async () => expect((await h.repo()).problem?.at).toBeGreaterThan(first?.at ?? 0), SETTLES);
    expect((await h.repo()).problem?.since).toBe(first?.since);
    expect(h.told).toHaveLength(1);

    // The press reads as waiting over the problem until its push goes, so `backup now --wait` waits for that push.
    await hook(main, "exit 0");
    expect((await h.backup.now()).repos[0]?.state).toBe("waiting");
    await waitFor(async () => expect(await remoteHead(origin)).toBe(await sh(main, "rev-parse", "HEAD")), SETTLES);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("a gate holds the push as its problem until the person allows what it found", async () => {
    const { main, origin } = await workspace();
    const h = harness(main, "hands-off");
    const asked: BackupGateContext[] = [];
    h.backup.registerGate(async (context) => {
        asked.push(context);
        return context.allowedThrough === context.to ? undefined : { kind: "secret", reason: "a token in .env", findings: [{ path: ".env", rule: ".env file" }] };
    });
    const before = await remoteHead(origin);
    const head = await commit(main, ".env", "TOKEN=x");
    h.moved();
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "secret", findings: [{ path: ".env", rule: ".env file" }] }), SETTLES);
    expect(asked[0]).toMatchObject({ repo: "app", dir: main, from: before, to: head });
    expect(await remoteHead(origin)).toBe(before);
    expect(h.pushes()).toBe(0);

    const { head: shown } = await h.repo();
    h.backup.allow("app", shown ?? "");
    expect(h.backup.allowedThrough("app")).toBe(head);
    await waitFor(async () => expect(await remoteHead(origin)).toBe(head), SETTLES);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("following the remote into a clash is a remote-clash problem and one feed line per new clash", async () => {
    const { main } = await workspace();
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    const clash = { status: "conflicted", commits: 1, ahead: 1, paths: ["b.ts", "a.ts"] } as const;
    h.backup.followed([{ repo: "app", outcome: clash }]);
    h.backup.followed([{ repo: "app", outcome: clash }]);
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "remote-clash", paths: ["a.ts", "b.ts"] }), SETTLES);
    await pause(100);
    expect(h.feed).toEqual(["app: the remote has changes that clash with yours in a.ts, b.ts"]);

    h.backup.followed([{ repo: "app", outcome: { ...clash, paths: ["c.ts"] } }]);
    await waitFor(() => expect(h.feed).toHaveLength(2), SETTLES);
    // A clash holds the sends until it is resolved; the follow that finds the branch current again clears it.
    h.moved();
    await pause();
    expect(h.pushes()).toBe(0);
    h.backup.followed([{ repo: "app", outcome: { status: "current", ahead: 1 } }]);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("a pressed push that met the clash itself is that same problem, naming the files", async () => {
    const { main, origin, other } = await workspace();
    await commit(other, "a.txt", "theirs");
    await sh(other, "push", "-q", "origin", "main");
    const h = harness(main, "hands-on");
    await commit(main, "a.txt", "mine");
    h.catchUpWith(async () => ({ status: "conflicted", commits: 1, ahead: 1, paths: ["a.txt"] }));
    await h.press();
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "remote-clash", paths: ["a.txt"] }), SETTLES);
    expect(h.feed).toEqual(["app: the remote has changes that clash with yours in a.txt"]);
    expect(await remoteHead(origin)).toBe(await sh(other, "rev-parse", "HEAD"));
});

test("a fetch the remote refused for its credential reads as auth, naming the host", async () => {
    const { main } = await workspace();
    const h = harness(main, "hands-off");
    h.backup.followed([{ repo: "app", outcome: { status: "fetch-failed", reason: "fatal: Authentication failed for 'https://github.com/acme/site.git/'" } }]);
    await waitFor(async () => expect((await h.repo()).problem).toMatchObject({ kind: "auth", host: "github.com" }), SETTLES);
    h.backup.followed([{ repo: "app", outcome: { status: "current", ahead: 0 } }]);
    await waitFor(async () => expect((await h.repo()).problem).toBeUndefined(), SETTLES);
});

test("hands-off, a detached HEAD says nothing can be backed up, until a branch is checked out again", async () => {
    const { main } = await workspace();
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    await sh(main, "checkout", "-q", "--detach");
    h.moved();
    await waitFor(async () => expect(await h.repo()).toMatchObject({ state: "problem", problem: { kind: "other" } }), SETTLES);
    expect((await h.repo()).branch).toBeUndefined();
    expect(h.pushes()).toBe(0);

    await sh(main, "checkout", "-q", "main");
    expect((await h.repo()).problem).toBeUndefined();
});

test("hands-off, a rebase under way detaches HEAD without that being a problem to hand over", async () => {
    const { main } = await workspace();
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    // An interactive rebase stopped at its one pick, as a person or an agent leaves it while resolving or editing.
    await exec("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", "rebase", "-q", "-i", "HEAD~1"], {
        env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i -e s/^pick/edit/" },
    });
    expect(await sh(main, "status", "--porcelain=v2", "--branch")).toContain("# branch.head (detached)");
    h.moved();
    await pause();
    expect((await h.repo()).problem).toBeUndefined();
    expect(h.told).toEqual([]);
    expect(h.pushes()).toBe(0);
});

test("a problem handed to an agent says so, and the hand-over is spent for good", async () => {
    const { main } = await workspace();
    await hook(main, "exit 1");
    const h = harness(main, "hands-off");
    await commit(main, "b.txt", "mine");
    h.moved();
    await waitFor(async () => expect((await h.repo()).problem?.kind).toBe("hook"), SETTLES);
    expect(h.backup.markFixing("app", "conv-1")).toBe(true);
    expect((await h.repo()).problem).toMatchObject({ fixing: { conversation: "conv-1" }, handedOver: true });
    h.backup.unmarkFixing("app");
    expect((await h.repo()).problem).toMatchObject({ handedOver: true });
    expect((await h.repo()).problem?.fixing).toBeUndefined();
});
