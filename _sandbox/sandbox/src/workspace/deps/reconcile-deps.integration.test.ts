import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import type { ManagedProcesses } from "../../processes/managed-processes.js";
import { createDependencyCoordinator, type DependencyCoordinator, type DependencyCoordinatorDeps } from "./reconcile-deps.js";

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), "reconcile-"));
const write = async (root: string, path: string, content = "{}"): Promise<void> => {
    const full = join(root, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
};
const drifted = async (root: string, dir = "app", name = "left-pad"): Promise<void> => {
    await write(root, `${dir}/package.json`, JSON.stringify({ name: dir, dependencies: { [name]: "^1.0.0" } }));
    await write(root, `${dir}/pnpm-lock.yaml`, "");
    await mkdir(join(root, dir, "node_modules"), { recursive: true });
};
const silent = { info: () => undefined, warn: () => undefined } as unknown as Logger;
const land = (agentId: string, ...repos: { repo: string; from: string; dir: string }[]) => ({ kind: "land" as const, agentId, branch: `agent/${agentId}`, repos });

// Records the panels started, and none of them ever READS as running: a project whose install panel is up reports
// `installing` rather than `stale`, so a fake that held a key for a few milliseconds let a maintenance pass in flight
// rewrite the state under the next assertion about drift. A test about an install's own lifetime brings its own fake.
const recording = (started: string[]): ManagedProcesses =>
    unstubbed<ManagedProcesses>("processes", { start: async (key) => void started.push(key), stop: () => undefined, running: () => false });

const coordinator = (root: string, processes: ManagedProcesses, over: Partial<DependencyCoordinatorDeps> = {}): DependencyCoordinator =>
    createDependencyCoordinator({ workspace: { root }, processes, logger: silent, requestsPath: join(root, "requests.json"), settleMs: 20, installMaxMs: 200, ...over });

const settle = (condition: () => boolean): Promise<void> => waitFor(() => expect(condition()).toBe(true), SETTLES);

const watch = (): { subscribe: (listener: (paths: string[]) => void) => () => void; emit: (paths: string[]) => void } => {
    const listeners = new Set<(paths: string[]) => void>();
    return {
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        emit: (paths) => listeners.forEach((listener) => listener(paths)),
    };
};

test("a requested first-time setup wakes the coordinator without needing a land", async () => {
    const root = await workspace();
    await write(root, "app/package.json", `{"dependencies":{"left-pad":"^1.0.0"}}`);
    const started: string[] = [];
    const deps = coordinator(root, recording(started));

    const result = await deps.requestInstall(["app"], { kind: "request", conversationId: "conversation-1" });
    expect(result.queued).toEqual(["app"]);
    await settle(() => started.length > 0);
    expect(started).toEqual(["app--install"]);
});

test("a queued first-time setup whose panel did not start is tried again by the next status read, and by the next daemon", async () => {
    const root = await workspace();
    await write(root, "app/package.json", `{"dependencies":{"left-pad":"^1.0.0"}}`);
    const stranded = coordinator(root, unstubbed<ManagedProcesses>("processes", { start: () => Promise.reject(new Error("tmux unavailable")), running: () => false }));
    const failed: string[] = [];
    stranded.subscribeFailures(({ dir }) => failed.push(dir));
    await stranded.requestInstall(["app"], { kind: "request", conversationId: "conversation-1" });
    await settle(() => failed.length === 1);
    await stranded.status();
    await settle(() => failed.length === 2);

    // The request outlives the first daemon on disk, what a mid-setup restart leaves.
    const started: string[] = [];
    const stop = coordinator(root, recording(started)).watch(watch().subscribe);
    await settle(() => started.length > 0);
    expect(started).toEqual(["app--install"]);
    stop();
});

describe("the quiet window around a burst of writes", () => {
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => void jest.useRealTimers());

    // The checkout's manifest is on disk before the coordinator exists: written after it, the drift would race the
    // coordinator's own startup scan. The watcher's first batch arrives as the coordinator subscribes, which `watch` does
    // before it schedules its startup pass, so the window is armed first and every pass waits for quiet.
    const burst = async (): Promise<{ started: string[]; deps: DependencyCoordinator; arrive: (listener: (paths: string[]) => void) => () => void; emit: (paths: string[]) => void }> => {
        const root = await workspace();
        await drifted(root);
        const started: string[] = [];
        const changes = watch();
        const arrive = (listener: (paths: string[]) => void): (() => void) => {
            const unsubscribe = changes.subscribe(listener);
            listener(["app/package.json"]);
            return unsubscribe;
        };
        return { started, deps: coordinator(root, recording(started)), arrive, emit: changes.emit };
    };

    test("a manifest installs only once the source written after it has gone quiet too", async () => {
        const { started, deps, arrive, emit } = await burst();
        const stop = deps.watch(arrive);
        await advanceTimersByTimeAsync(15);
        emit(["app/src/main.ts"]);
        // 30 ms in, past the 20 the manifest armed on its own: the window still waits, so no pass has begun.
        await advanceTimersByTimeAsync(15);
        expect(jest.getTimerCount()).toBe(1);
        expect(started).toEqual([]);
        await advanceTimersByTimeAsync(10);
        await settle(() => started.length > 0);
        expect(started).toEqual(["app--install"]);
        stop();
    });

    test("stopping cancels the queued install, and stopping again leaves a replacement's window alone", async () => {
        const { started, deps, arrive } = await burst();
        const stop = deps.watch(arrive);
        const ended = deps.installEnded("app");
        stop();
        expect(await ended).toBe(false);
        expect([started, jest.getTimerCount()]).toEqual([[], 0]);

        const stopNext = deps.watch(arrive);
        stop();
        await advanceTimersByTimeAsync(15);
        expect(jest.getTimerCount()).toBe(1);
        await advanceTimersByTimeAsync(5);
        await settle(() => started.length > 0);
        expect(started).toEqual(["app--install"]);
        stopNext();
    });
});

test("stopping while the install lane is prepared prevents the install", async () => {
    const root = await workspace();
    await drifted(root);
    const started: string[] = [];
    const preparing = Promise.withResolvers<void>();
    const lane = Promise.withResolvers<string>();
    const deps = coordinator(root, recording(started), {
        lane: () => {
            preparing.resolve();
            return lane.promise;
        },
    });
    const stop = deps.watch(watch().subscribe);
    const ended = deps.installEnded("app");
    await preparing.promise;
    stop();
    lane.resolve("pnpm install");
    expect(await ended).toBe(false);
    expect(started).toEqual([]);
});

// 2026-10-20: the coordinator waited out an install by asking `running` every two seconds, and `mcp__deps__install` by
// re-scanning the workspace every two; both are woken by the install pane's own end now.
test("drift a status read finds is installed as the line its lane gives it, and the pane's end is reported once its outcome is written down", async () => {
    const root = await workspace();
    await drifted(root);
    const pane = Promise.withResolvers<void>();
    const commands: string[] = [];
    let running = false;
    const deps = coordinator(
        root,
        unstubbed<ManagedProcesses>("processes", {
            start: async (_key, spec) => {
                commands.push(spec.command);
                running = true;
            },
            running: () => running,
            whenEnded: () => pane.promise,
            stop: () => undefined,
        }),
        { installMaxMs: 120_000, lane: async (command) => `queued-in-lane ${command}` },
    );
    expect((await deps.status())[0]?.state).toBe("stale");
    await settle(() => commands.length > 0);
    expect(commands).toEqual(["queued-in-lane pnpm install"]);
    const reported = deps.installEnded("app");
    await mkdir(join(root, "app", "node_modules", "left-pad"), { recursive: true });
    running = false;
    pane.resolve();
    expect(await reported).toBe(true);
    expect((await deps.status())[0]?.state).toBe("ready");
});

test("an install that outruns its watch window is stopped rather than left going", async () => {
    const root = await workspace();
    await drifted(root);
    let running = false;
    const stopped: string[] = [];
    const deps = coordinator(
        root,
        unstubbed<ManagedProcesses>("processes", {
            start: async () => void (running = true),
            running: () => running,
            whenEnded: () => new Promise(() => undefined),
            stop: async (key) => {
                running = false;
                stopped.push(key);
            },
        }),
        { installMaxMs: 5 },
    );
    await deps.status();
    await settle(() => stopped.length > 0);
    expect(stopped).toEqual(["app--install"]);
});

// The first land's panel fails, so its cause is still held when the next observation of the same drift arrives; the
// second start writes the dependency, or every later pass would find the same drift again.
test.each<[string, (deps: DependencyCoordinator) => void, string]>([
    [
        "is not erased by the watcher seeing the same manifest",
        (deps) =>
            deps.watch((listener) => {
                listener(["app/package.json"]);
                return () => undefined;
            }),
        "agent-1",
    ],
    ["is replaced by a newer land in the same project", (deps) => void deps.reconcileLand(land("agent-2", { repo: "app", from: "abc", dir: "app" })), "agent-2"],
])("the land that caused a deferred install %s", async (_what, then, credited) => {
    const root = await workspace();
    await drifted(root);
    let attempts = 0;
    const processes = unstubbed<ManagedProcesses>("processes", {
        start: async () => {
            attempts += 1;
            if (attempts === 1) {
                throw new Error("tmux unavailable");
            }
            await mkdir(join(root, "app/node_modules/left-pad"), { recursive: true });
        },
        running: () => false,
    });
    const deps = coordinator(root, processes, { settleMs: 5 });
    const credits: unknown[] = [];
    const failed: string[] = [];
    deps.subscribe(({ origin }) => credits.push(origin.kind === "land" ? origin.agentId : origin.kind));
    deps.subscribeFailures(({ dir }) => failed.push(dir));

    await deps.reconcileLand(land("agent-1", { repo: "app", from: "abc", dir: "app" }));
    await settle(() => failed.length > 0);
    then(deps);
    await settle(() => credits.length > 0);
    expect(credits).toEqual([credited]);
});

// A checkout git cannot read carries no manifest, so nothing never installed is installed on a guess (`untouched`).
test("a land is credited with the drift of the repos it changed, the root repo with its own folders and not a nested repo's", async () => {
    const root = await workspace();
    await drifted(root, "video", "remotion");
    await drifted(root, "nested", "vue");
    await mkdir(join(root, "nested", ".git"), { recursive: true });
    await write(root, "untouched/package.json", `{"dependencies":{"zod":"4"}}`);
    const deps = coordinator(root, recording([]));
    const origins: Record<string, string> = {};
    deps.subscribe(({ dir, origin }) => (origins[dir] = origin.kind));

    const outcome = await deps.reconcileLand(land("agent-1", { repo: "root", from: "abc", dir: join(root, "no-such-checkout") }));
    await settle(() => Object.keys(origins).length === 2);
    expect(outcome?.missing).toBe(1);
    expect(origins).toEqual({ nested: "external", video: "land" });
});

test("command failure evidence is scoped to the project the turn started in", async () => {
    const root = await workspace();
    await drifted(root, "one", "vue");
    await drifted(root, "two", "left-pad");
    await write(root, "two/node_modules/left-pad/package.json");
    const deps = coordinator(root, recording([]));
    expect(await deps.issueAt("two")).toBeUndefined();
    expect(await deps.issueAt("one/src")).toMatchObject({ dir: "one", state: "stale", names: ["vue"] });
});

test("a land that brought a project the main tree never installed installs it, and leaves one dropped in by hand alone", async () => {
    const root = await workspace();
    const manifest = JSON.stringify({ name: "video", dependencies: { remotion: "4.0.0" } });
    // A conversation's checkout of the root repo, whose turn started on `from` and committed the project.
    const branch = await workspace();
    const git = async (...args: string[]): Promise<string> =>
        (await promisify(execFile)("git", ["-C", branch, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args])).stdout.trim();
    await git("init", "-q");
    await git("commit", "-q", "--allow-empty", "-m", "base");
    const from = await git("rev-parse", "HEAD");
    await write(branch, "video/package.json", manifest);
    await git("add", "-A");
    await git("commit", "-qm", "work");
    // The land wrote the branch's project into the main tree; the other one arrived some other way.
    await write(root, "video/package.json", manifest);
    await write(root, "dropped/package.json", JSON.stringify({ name: "dropped", dependencies: { "left-pad": "1.0.0" } }));
    const started: string[] = [];

    const outcome = await coordinator(root, recording(started)).reconcileLand(land("agent-1", { repo: "root", from, dir: branch }));
    await settle(() => started.length > 0);
    expect(outcome).toEqual({ missing: 1, started: [], deferred: true });
    expect(started).toEqual(["video--install"]);
});
