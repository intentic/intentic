import { WORKSPACE_ROOT } from "@intentic/constants";
import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createManagedProcesses, launchEnv, type ProcessRunner, type ProcessSpec } from "./managed-processes.js";

// Records launches and lets a test drive each session's foreground command, mirroring tmux. Absent means destroyed; a
// launch starts at "node", tests set "zsh" to simulate completion.
const fakeRunner = () => {
    const launches: { session: string; spec: ProcessSpec & { port: number } }[] = [];
    const killed: string[] = [];
    const cmd = new Map<string, string>();
    const runner: ProcessRunner = {
        launch: async (session, spec) => {
            launches.push({ session, spec });
            cmd.set(session, "node");
        },
        kill: (session) => {
            killed.push(session);
            cmd.delete(session);
        },
        states: async () => new Map(cmd),
    };
    return { runner, launches, killed, cmd };
};

const SPEC: ProcessSpec = { command: "pnpm dev", cwd: `${WORKSPACE_ROOT}/app/operator` };

afterEach(() => {
    jest.useRealTimers();
});

test("start launches tmux session panel-<key> with the assigned port, exposed via portOf", async () => {
    const { runner, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    expect(launches[0]?.session).toBe("panel-app");
    expect(launches[0]?.spec.command).toBe("pnpm dev");
    expect(launches[0]?.spec.cwd).toBe("/work/app/operator");
    // The manager assigns a real free port; the runner sees it and portOf reports it.
    const port = panels.portOf("app");
    expect(port).toBeGreaterThan(0);
    expect(launches[0]?.spec.port).toBe(port);
    expect(panels.running("app")).toBe(true);
    expect(panels.running("site")).toBe(false);
    expect(panels.portOf("site")).toBeUndefined();
    panels.stopAll();
});

test("a second start of the same key is ignored while it is running", async () => {
    const { runner, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    await panels.start("app", SPEC);
    expect(launches).toHaveLength(1);
    panels.stopAll();
});

test("two panels run concurrently with separate ports and separate sessions", async () => {
    const { runner, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    await panels.start("site--web", { command: "pnpm dev", cwd: `${WORKSPACE_ROOT}/site` });
    expect(launches.map((launch) => launch.session)).toEqual(["panel-app", "panel-site--web"]);
    expect(panels.portOf("app")).not.toBe(panels.portOf("site--web"));
    panels.stopAll();
});

test("stop kills only the targeted panel's session", async () => {
    const { runner, killed } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    await panels.start("site", { command: "pnpm dev", cwd: `${WORKSPACE_ROOT}/site/operator` });
    panels.stop("app");
    expect(killed).toEqual(["panel-app"]);
    expect(panels.running("app")).toBe(false);
    expect(panels.portOf("app")).toBeUndefined();
    expect(panels.running("site")).toBe(true);
    panels.stopAll();
});

test("stopAll kills everything", async () => {
    const { runner, killed } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    await panels.start("site", { command: "pnpm dev", cwd: `${WORKSPACE_ROOT}/site/operator` });
    panels.stopAll();
    expect(killed.toSorted()).toEqual(["panel-app", "panel-site"]);
    expect(panels.running("app")).toBe(false);
    expect(panels.running("site")).toBe(false);
});

test("a session killed externally (vanished from tmux) drops out of running", async () => {
    jest.useFakeTimers();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    cmd.delete("panel-app");
    await advanceTimersByTimeAsync(2100);
    expect(panels.running("app")).toBe(false);
});

test("a tmux listing that fails leaves every run tracked and logs why, rather than reporting them finished", async () => {
    jest.useFakeTimers();
    const { runner } = fakeRunner();
    const warned: unknown[] = [];
    const failure = new Error("tmux: server busy");
    const panels = createManagedProcesses(
        {
            ...runner,
            states: async () => {
                throw failure;
            },
        },
        { logger: { warn: (payload: unknown) => void warned.push(payload) } },
    );
    await panels.start("job", { ...SPEC, oneShot: true });
    await panels.start("app", SPEC);
    await advanceTimersByTimeAsync(6100);
    expect(panels.running("job")).toBe(true);
    expect(panels.runOf("job")).toEqual({ running: true });
    expect(panels.running("app")).toBe(true);
    expect(warned).toEqual([{ err: failure }, { err: failure }, { err: failure }]);
    panels.stopAll();
});

test("a dev panel sitting at its shell prompt (Ctrl+C'd server) stays running", async () => {
    jest.useFakeTimers();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    cmd.set("panel-app", "zsh");
    await advanceTimersByTimeAsync(60_000);
    expect(panels.running("app")).toBe(true);
    panels.stopAll();
});

test("a oneShot job stays running while its command is in the foreground, even past the grace", async () => {
    jest.useFakeTimers();
    const { runner } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await advanceTimersByTimeAsync(60_000);
    expect(panels.running("job")).toBe(true);
    panels.stopAll();
});

test("a oneShot job completes on the first prompt signal once the job was seen, without waiting for a poll tick", async () => {
    let onPrompt: (() => void) | undefined;
    const { runner, cmd, killed } = fakeRunner();
    const panels = createManagedProcesses(runner, {
        onPromptWatch: (signal) => {
            onPrompt = signal;
            return () => {
                onPrompt = undefined;
            };
        },
    });
    await panels.start("job", { ...SPEC, oneShot: true });
    onPrompt?.();
    expect(panels.running("job")).toBe(true);
    cmd.set("panel-job", "zsh");
    onPrompt?.();
    await waitFor(() => expect(panels.running("job")).toBe(false));
    expect(killed).toEqual([]);
});

// 2026-10-20: an install's waiter awaits this rather than asking `running` every two seconds.
test("whenEnded resolves the moment a one-shot's prompt signal ends it, and at once for a key not running", async () => {
    let onPrompt: (() => void) | undefined;
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner, {
        onPromptWatch: (signal) => {
            onPrompt = signal;
            return () => undefined;
        },
    });
    await panels.whenEnded("never-started");
    await panels.start("job", { ...SPEC, oneShot: true });
    let ended = false;
    const waiting = panels.whenEnded("job").then(() => {
        ended = true;
    });
    onPrompt?.();
    await Promise.resolve();
    expect(ended).toBe(false);
    cmd.set("panel-job", "zsh");
    onPrompt?.();
    await waiting;
    expect(panels.running("job")).toBe(false);
});

test("whenEnded resolves on a stop and on stopAll", async () => {
    const { runner } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    await panels.start("site", SPEC);
    const app = panels.whenEnded("app");
    const site = panels.whenEnded("site");
    await panels.stop("app");
    await app;
    expect(panels.running("site")).toBe(true);
    panels.stopAll();
    await site;
    expect(panels.running("site")).toBe(false);
});

test("a oneShot job completes after two consecutive prompt sightings on the poll tick: the session lingers unkilled", async () => {
    jest.useFakeTimers();
    const { runner, cmd, killed } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await advanceTimersByTimeAsync(2100);
    cmd.set("panel-job", "zsh");
    await advanceTimersByTimeAsync(2000);
    // One prompt sighting is not completion: it could be the shell between two chained commands.
    expect(panels.running("job")).toBe(true);
    await advanceTimersByTimeAsync(2000);
    expect(panels.running("job")).toBe(false);
    // The sweep only untracked it: no kill, so the finished job's shell stays attachable.
    expect(killed).toEqual([]);
});

/* `runOf` is what separates a finished run from an idle dev server once both are a shell at a prompt: the terminals
 * list reads it to say "job" instead of "panel" (so the finished run leaves the tab strip) and the session sweep
 * reads its stamp to age the leftover shell out. */
// The two poll ticks a completion takes: one that sees the command running, then the pair of prompt sightings.
const untilComplete = async (cmd: Map<string, string>, session: string): Promise<void> => {
    await advanceTimersByTimeAsync(2100);
    cmd.set(session, "zsh");
    await advanceTimersByTimeAsync(4000);
};

test("a finished oneShot is remembered as a run that ended; a dev server is no run at all", async () => {
    jest.useFakeTimers();
    const startedAt = Date.now();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await panels.start("app", SPEC);

    expect(panels.runOf("job")).toEqual({ running: true });
    expect(panels.runOf("app")).toBeUndefined();
    expect(panels.runOf("never-started")).toBeUndefined();

    await untilComplete(cmd, "panel-job");

    // Stamped when the sweep saw the prompt (the third tick), not when this is read: the sweep's clock runs from the
    // end of the run.
    expect(panels.runOf("job")).toEqual({ running: false, finishedAt: startedAt + 6000 });
    // The dev server never left the foreground and is still not a run.
    expect(panels.runOf("app")).toBeUndefined();
    panels.stopAll();
});

test("re-running a oneShot key drops the completion of the run before it", async () => {
    jest.useFakeTimers();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await untilComplete(cmd, "panel-job");
    expect(panels.runOf("job")?.running).toBe(false);

    await panels.start("job", { ...SPEC, oneShot: true });

    expect(panels.runOf("job")).toEqual({ running: true });
    panels.stopAll();
});

// Stop takes the session with it, so there is no leftover shell to list or to age out afterwards.
test("stopping a oneShot leaves no finished run behind", async () => {
    const { runner } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });

    await panels.stop("job");

    expect(panels.runOf("job")).toBeUndefined();
});

test("a single prompt sighting between chained commands does not complete a oneShot job", async () => {
    jest.useFakeTimers();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await advanceTimersByTimeAsync(2100);
    cmd.set("panel-job", "zsh");
    await advanceTimersByTimeAsync(2000);
    cmd.set("panel-job", "node");
    await advanceTimersByTimeAsync(2000);
    cmd.set("panel-job", "zsh");
    await advanceTimersByTimeAsync(2000);
    // The streak reset on the next chained command; one fresh sighting is again not completion.
    expect(panels.running("job")).toBe(true);
    await advanceTimersByTimeAsync(2000);
    expect(panels.running("job")).toBe(false);
});

test("a oneShot job never observed running (instant failure) completes only after the boot grace", async () => {
    jest.useFakeTimers();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    // The command failed before the first sweep: the pane shows only the booted shell at its prompt.
    cmd.set("panel-job", "zsh");
    await advanceTimersByTimeAsync(8100);
    expect(panels.running("job")).toBe(true);
    await advanceTimersByTimeAsync(6000);
    expect(panels.running("job")).toBe(false);
});

test("a start after a crash relaunches into a fresh session", async () => {
    jest.useFakeTimers();
    const { runner, cmd, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    cmd.delete("panel-app");
    await advanceTimersByTimeAsync(2100);
    await panels.start("app", SPEC);
    expect(launches).toHaveLength(2);
    expect(panels.running("app")).toBe(true);
    panels.stopAll();
});

test("a launch failure propagates to the caller and leaves nothing tracked", async () => {
    const runner: ProcessRunner = {
        launch: async () => {
            throw new Error("tmux failed");
        },
        kill: () => {},
        states: async () => new Map(),
    };
    const panels = createManagedProcesses(runner);
    await expect(panels.start("app", SPEC)).rejects.toThrow("tmux failed");
    expect(panels.running("app")).toBe(false);
});

/* Launch environments disable pnpm's unsolicited install before a process starts. */
test("the launch env carries the assigned port, the run dir's bin, its own history and pnpm's unasked-for install switched off", () => {
    const env = launchEnv({ ...SPEC, port: 4321, portEnv: ["API_PORT"], env: { INTENTIC_DAEMON: "http://127.0.0.1:8787" } }, "/usr/bin");
    expect(env["PORT"]).toBe("4321");
    expect(env["API_PORT"]).toBe("4321");
    expect(env["PATH"]).toBe("/work/app/operator/node_modules/.bin:/usr/bin");
    expect(env["HISTFILE"]).toBe("/tmp/intentic-panel-4321.zsh_history");
    expect(env["INTENTIC_DAEMON"]).toBe("http://127.0.0.1:8787");
    expect(env["UV_THREADPOOL_SIZE"]).toBe("4");
    expect(env["GOMAXPROCS"]).toBe("4");
    expect(env["RAYON_NUM_THREADS"]).toBe("4");
    expect(env["TOKIO_WORKER_THREADS"]).toBe("4");
    expect(env["ROLLDOWN_WORKER_THREADS"]).toBe("4");
    expect(env["ROLLDOWN_MAX_BLOCKING_THREADS"]).toBe("4");
    expect(env["PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN"]).toBe("false");
    expect(env["npm_config_verify-deps-before-run"]).toBeUndefined();
    expect(env["npm_config_verify_deps_before_run"]).toBeUndefined();
});

test("a desktop run is handed the sandbox desktop's DISPLAY; any other run, and a desktop that will not start, are not", async () => {
    const { runner, launches } = fakeRunner();
    const warned: unknown[] = [];
    let desktopUp = true;
    const panels = createManagedProcesses(runner, {
        desktopEnv: async () => {
            if (!desktopUp) {
                throw new Error("Xvfb would not start");
            }
            return { DISPLAY: ":100" };
        },
        logger: { warn: (payload: unknown) => void warned.push(payload) },
    });
    await panels.start("game", { ...SPEC, desktop: true, env: { INTENTIC_PANEL_TOKEN: "t" } });
    await panels.start("site", SPEC);
    desktopUp = false;
    await panels.start("broken", { ...SPEC, desktop: true });
    expect(launches.map((launch) => launch.spec.env)).toEqual([{ INTENTIC_PANEL_TOKEN: "t", DISPLAY: ":100" }, undefined, undefined]);
    // The run without its desktop still started, and the log says why it has no display.
    expect(panels.running("broken")).toBe(true);
    expect(warned).toEqual([{ err: new Error("Xvfb would not start"), key: "broken" }]);
    panels.stopAll();
});

test("a managed command can explicitly choose its thread pool", () => {
    expect(launchEnv({ ...SPEC, port: 4321, env: { UV_THREADPOOL_SIZE: "8", RAYON_NUM_THREADS: "12" } }, "/usr/bin")).toMatchObject({
        UV_THREADPOOL_SIZE: "8",
        RAYON_NUM_THREADS: "12",
    });
});
