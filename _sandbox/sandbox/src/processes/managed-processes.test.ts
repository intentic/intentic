import { WORKSPACE_ROOT } from "@intentic/constants";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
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

test("starts of one key made together launch one session, on the port portOf answers", async () => {
    const { runner, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await Promise.all([panels.start("app", SPEC), panels.start("app", SPEC)]);
    await panels.start("app", SPEC);
    expect(launches).toEqual([{ session: "panel-app", spec: { ...SPEC, port: panels.portOf("app") ?? 0 } }]);
    expect(panels.running("app")).toBe(true);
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

test("a session gone from tmux drops out of running, and a start then launches it afresh", async () => {
    jest.useFakeTimers();
    const { runner, cmd, launches } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("app", SPEC);
    cmd.delete("panel-app");
    await advanceTimersByTimeAsync(2100);
    expect(panels.running("app")).toBe(false);
    await panels.start("app", SPEC);
    expect(launches).toHaveLength(2);
    panels.stopAll();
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
    expect(panels.serverKeys()).toEqual(["app"]);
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

// 2026-10-20: an install's waiter awaits whenEnded rather than asking `running` every two seconds.
test("a oneShot job seen running ends on its first prompt signal, and whoever waited on it hears at once", async () => {
    let onPrompt: () => void = () => undefined;
    const { runner, cmd, killed } = fakeRunner();
    const panels = createManagedProcesses(runner, {
        onPromptWatch: (signal) => {
            onPrompt = signal;
            return () => undefined;
        },
    });
    await panels.whenEnded("never-started");
    await panels.start("job", { ...SPEC, oneShot: true });
    const ended = panels.whenEnded("job");
    onPrompt();
    expect(panels.running("job")).toBe(true);
    cmd.set("panel-job", "zsh");
    onPrompt();
    await ended;
    expect(panels.running("job")).toBe(false);
    // Only untracked: the finished job's shell stays attachable.
    expect(killed).toEqual([]);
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

/* `runOf` is what separates a finished run from an idle dev server once both are a shell at a prompt: the terminals
 * list reads it to say "job" instead of "panel" (so the finished run leaves the tab strip) and the session sweep
 * reads its stamp to age the leftover shell out. */
// What tells a finished run from an idle dev server once both are a shell at a prompt.
test("a finished oneShot is a run that ended, until it runs again or is stopped; a dev server is no run at all", async () => {
    jest.useFakeTimers();
    const startedAt = Date.now();
    const { runner, cmd } = fakeRunner();
    const panels = createManagedProcesses(runner);
    await panels.start("job", { ...SPEC, oneShot: true });
    await panels.start("app", SPEC);
    expect(panels.runOf("job")).toEqual({ running: true });

    await advanceTimersByTimeAsync(2100);
    cmd.set("panel-job", "zsh");
    await advanceTimersByTimeAsync(4000);
    // Stamped when the sweep saw the second prompt, not when this is read.
    expect(panels.runOf("job")).toEqual({ running: false, finishedAt: startedAt + 6000 });
    expect(panels.runOf("app")).toBeUndefined();

    await panels.start("job", { ...SPEC, oneShot: true });
    expect(panels.runOf("job")).toEqual({ running: true });
    await panels.stop("job");
    expect(panels.runOf("job")).toBeUndefined();
    panels.stopAll();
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

test("the launch env carries the assigned port, the run dir's bin and the run's own env over the defaults", () => {
    expect(launchEnv({ ...SPEC, port: 4321, portEnv: ["API_PORT"], env: { UV_THREADPOOL_SIZE: "8" } }, "/usr/bin")).toMatchObject({
        PORT: "4321",
        API_PORT: "4321",
        PATH: `${SPEC.cwd}/node_modules/.bin:/usr/bin`,
        UV_THREADPOOL_SIZE: "8",
        // A bundler would otherwise start a thread per core in every panel.
        GOMAXPROCS: "4",
        RAYON_NUM_THREADS: "4",
        // pnpm installs unasked before a script otherwise.
        PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
    });
});
