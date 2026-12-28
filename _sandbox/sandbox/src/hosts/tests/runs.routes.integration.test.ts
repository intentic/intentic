import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { type DeviceRun, RUN_TARGETS_FILE, SANDBOX_JOB_DEVICE } from "@intentic/sandbox-contract/schemas/run-targets";
import type { Services } from "../../composition.js";
import type { TerminalRunner, TerminalRunOptions } from "../../terminal/terminal-run.js";
import { createRunGrants } from "../device-door.js";
import type { DeviceRuns } from "../runs/device-runs.js";
import { createRunsRoutes, readRunTargets, runSession } from "../runs/runs.routes.js";

// The editor's "Run on <device>": what each repository declares, read off its own file, and a run that is the same
// `devices run` an agent types, in a terminal, holding a grant for its one computer while it lasts.

const workspace = (): string => {
    const root = mkdtempSync(join(tmpdir(), "runs-routes-"));
    mkdirSync(join(root, "app", ".git"), { recursive: true });
    mkdirSync(join(root, "app", STATE_DIR), { recursive: true });
    writeFileSync(
        join(root, "app", RUN_TARGETS_FILE),
        JSON.stringify({
            targets: [
                { name: "desktop", device: "rog", build: "make win", artifact: { "app.exe": "out/app.exe" }, program: "app.exe" },
                { name: "web", command: "pnpm dev" },
            ],
        }),
    );
    mkdirSync(join(root, "broken", ".git"), { recursive: true });
    mkdirSync(join(root, "broken", STATE_DIR), { recursive: true });
    writeFileSync(join(root, "broken", RUN_TARGETS_FILE), JSON.stringify({ targets: [{ name: "../x", artifact: "/etc/passwd" }] }));
    mkdirSync(join(root, "quiet", ".git"), { recursive: true });
    return root;
};

test("each repository's file is read as it is: its targets, what is wrong with it, nothing for one without", async () => {
    const repos = await readRunTargets(workspace());
    expect(repos.map((entry) => entry.repo).toSorted()).toEqual(["app", "broken"]);
    const app = repos.find((entry) => entry.repo === "app");
    expect(app).toMatchObject({
        path: "app/.intentic/run.json",
        targets: [
            { name: "desktop", device: "rog", args: [], reach: [], isolated: false },
            { name: "web", command: "pnpm dev" },
        ],
    });
    const broken = repos.find((entry) => entry.repo === "broken");
    expect(broken?.targets).toEqual([]);
    expect(broken?.error).toContain("artifact");
});

const runner = () => {
    const ran: { session: string; command: string; cwd: string | undefined; grant: string | undefined }[] = [];
    const aborted: string[] = [];
    let finish: (result: { code: number; output: string }) => void = () => {};
    const fake: TerminalRunner = {
        running: () => false,
        run: async () => "",
        tryRun: async (session: string, command: string, options: TerminalRunOptions) => {
            ran.push({ session, command, cwd: options.cwd, grant: options.env?.["INTENTIC_RUN_GRANT"] });
            options.onStarted?.();
            return await new Promise<{ code: number; output: string }>((done, fail) => {
                finish = done;
                options.signal?.addEventListener("abort", () => {
                    aborted.push(session);
                    // A terminal takes a moment to end, in which Run can be pressed again.
                    setTimeout(() => fail(new Error("aborted")), 20);
                });
            });
        },
    } as unknown as TerminalRunner;
    return { fake, ran, aborted, finish: (code = 0, output = "") => finish({ code, output }) };
};

const routes = (
    root: string,
    online: boolean,
    features: string[],
    terminal: TerminalRunner | undefined,
    grants = createRunGrants(),
    deviceRuns: Partial<DeviceRuns> = {},
    terminalRun?: TerminalRunner,
) =>
    createRunsRoutes(
        {
            workspace: { root },
            config: { sandbox: { port: 8787 } },
            panelToken: "panel-secret",
            terminalRun,
            logger: { warn: () => {} },
            runGrants: grants,
            deviceRuns,
            capabilities: {
                list: async () => [
                    { id: "rog", kind: "device", config: { programs: "on" } },
                    { id: "omen", kind: "device", config: { programs: "off" } },
                ],
            },
            hostHub: { state: (id: string) => ({ online: online && id === "rog", facts: { features } }) },
        } as unknown as Pick<Services, "capabilities" | "config" | "hostHub" | "panelToken" | "runGrants" | "deviceRuns" | "workspace" | "logger" | "terminalRun">,
        terminal,
    );

const call = async <T>(procedure: unknown, input?: unknown): Promise<T> =>
    // the implemented procedure's handler, called as oRPC would
    await (procedure as { "~orpc": { handler: (options: unknown) => Promise<T> } })["~orpc"].handler({
        input,
        context: {},
        path: [],
        procedure,
        signal: undefined,
        lastEventId: undefined,
        errors: {},
    });

test("the list says which computers could take a run now, and why not", async () => {
    const { fake } = runner();
    const listed = await call<{ devices: unknown[] }>(routes(workspace(), true, ["programs"], fake).targets);
    expect(listed.devices).toEqual([
        { id: "rog", online: true, programs: true, allowed: true },
        { id: "omen", online: false, programs: false, allowed: false },
    ]);
});

test("a run is `devices run` in a job terminal from the repository, with a grant that ends when the run does", async () => {
    const root = workspace();
    const grants = createRunGrants();
    const { fake, ran, finish } = runner();
    const started = await call<{ session: string }>(routes(root, true, ["programs"], fake, grants).start, {
        repo: "app",
        target: "desktop",
        device: "rog",
    });
    expect(started.session).toBe(runSession("app", "desktop", "rog"));
    expect(started.session.startsWith("job-")).toBe(true);
    expect(ran).toEqual([
        { session: started.session, command: "devices run desktop --device rog --attach", cwd: join(root, "app"), grant: expect.any(String) },
    ]);
    const grant = ran[0]?.grant ?? "";
    expect(grants.allows(grant, "rog")).toBe(true);
    finish();
    await new Promise((done) => setTimeout(done, 0));
    expect(grants.allows(grant, "rog")).toBe(false);
});

test("a target nobody declared, and a computer that cannot take it, are refused before any terminal opens", async () => {
    const { fake, ran } = runner();
    await expect(call(routes(workspace(), true, ["programs"], fake).start, { repo: "app", target: "nope", device: "rog" })).rejects.toThrow(
        "no run target",
    );
    await expect(call(routes(workspace(), false, ["programs"], fake).start, { repo: "app", target: "desktop", device: "rog" })).rejects.toThrow(
        "not connected",
    );
    await expect(call(routes(workspace(), true, [], fake).start, { repo: "app", target: "desktop", device: "rog" })).rejects.toThrow("too old");
    // A target with only a command runs in the sandbox: there is nothing to carry to a computer.
    await expect(call(routes(workspace(), true, ["programs"], fake).start, { repo: "app", target: "web", device: "rog" })).rejects.toThrow(
        "sandbox only",
    );
    expect(ran).toEqual([]);
});

test("Run pressed again ends the terminal of the run before it, whose grant ends with it, and starts the run anew", async () => {
    const grants = createRunGrants();
    const { fake, ran, aborted } = runner();
    const runs = routes(workspace(), true, ["programs"], fake, grants);
    const input = { repo: "app", target: "desktop", device: "rog" };
    const first = await call<{ session: string }>(runs.start, input);
    const second = await call<{ session: string }>(runs.start, input);
    expect(second.session).toBe(first.session);
    expect(aborted).toEqual([first.session]);
    expect(ran).toHaveLength(2);
    expect(grants.allows(ran[0]?.grant ?? "", "rog")).toBe(false);
    expect(grants.allows(ran[1]?.grant ?? "", "rog")).toBe(true);
    // Pressed twice at once, one run is left: a second one would hold a grant nothing ends.
    await Promise.all([call(runs.start, input), call(runs.start, input)]);
    expect(ran.map((run) => grants.allows(run.grant ?? "", "rog"))).toEqual([false, false, false, true]);
});

test("Stop ends the run's terminal and stops the target's program on the computer, by id or by the target's name", async () => {
    const { fake, aborted } = runner();
    const stopped: string[] = [];
    const deviceRuns: Partial<DeviceRuns> = {
        stop: async (_device, id, ask) => {
            stopped.push(`${id} by ${ask?.by ?? "nobody"}`);
            return `Stopped ${id}, with everything it started.`;
        },
        stopNamed: async (_device, name, by) => {
            stopped.push(`name:${name} by ${by ?? "nobody"}`);
            return [{ id: "desktop-abc123", text: "Stopped desktop-abc123, with everything it started." }];
        },
    };
    const runs = routes(workspace(), true, ["programs"], fake, createRunGrants(), deviceRuns);
    const input = { repo: "app", target: "desktop", device: "rog" };
    const { session } = await call<{ session: string }>(runs.start, input);
    expect(await call(runs.stop, input)).toEqual({ stopped: [{ id: "desktop-abc123", text: expect.stringContaining("Stopped") }] });
    expect(aborted).toEqual([session]);
    await call(runs.stop, { ...input, id: "desktop-def456" });
    expect(stopped).toEqual(["name:desktop by the Apps view's Stop", "desktop-def456 by the Apps view's Stop"]);
});

test("a computer that cannot answer lists nothing and says why, never an empty list that reads as nothing running", async () => {
    const { fake } = runner();
    const failing: Partial<DeviceRuns> = {
        list: async () => {
            throw new Error("Run programs is off");
        },
    };
    expect(await call(routes(workspace(), true, ["programs"], fake, createRunGrants(), failing).active, { device: "rog" })).toEqual({
        runs: [],
        terminals: [],
        error: "Run programs is off",
    });
    expect(await call(routes(workspace(), false, ["programs"], fake).active, { device: "rog" })).toEqual({ runs: [], terminals: [] });
});

test("a run's terminal is the daemon's own runner's, so the terminals list keeps it as running; the Apps view lists it", async () => {
    // The runner the terminals list and the job reaper read (services.terminalRun): a run on a runner of its own read
    // as finished there, and the editor took its tab off the strip on the first tab switch.
    const { fake } = runner();
    let inFlight = 0;
    const shared: TerminalRunner = {
        visible: false,
        run: fake.run,
        tryRun: async (...args: Parameters<TerminalRunner["tryRun"]>) => {
            inFlight += 1;
            try {
                return await fake.tryRun(...args);
            } finally {
                inFlight -= 1;
            }
        },
        running: () => inFlight > 0,
    };
    const runs = routes(workspace(), true, ["programs"], undefined, createRunGrants(), { list: async () => [] }, shared);
    const { session } = await call<{ session: string }>(runs.start, { repo: "app", target: "desktop", device: "rog" });
    expect(shared.running(session)).toBe(true);
    expect(await call(runs.active, { device: "rog" })).toEqual({ runs: [], terminals: [{ repo: "app", target: "desktop", session }] });
    expect(await call(runs.active, { device: "omen" })).toMatchObject({ terminals: [] });
});

test("a program left running is followed again in its target's terminal with `devices attach`, or in the one still open", async () => {
    const root = workspace();
    const grants = createRunGrants();
    const { fake, ran, aborted, finish } = runner();
    const runs = routes(root, true, ["programs"], fake, grants);
    const input = { repo: "app", target: "desktop", device: "rog" };
    // Its run's terminal is gone (closed, or left with Ctrl+D): a new one follows the program by its id.
    const { session } = await call<{ session: string }>(runs.attach, { ...input, id: "desktop-abc123" });
    expect(session).toBe(runSession("app", "desktop", "rog"));
    expect(ran).toEqual([{ session, command: "devices attach desktop-abc123 --device rog", cwd: join(root, "app"), grant: expect.any(String) }]);
    expect(grants.allows(ran[0]?.grant ?? "", "rog")).toBe(true);
    // Pressed again while that terminal is open: the same terminal, not a second follower, and nothing ended.
    expect(await call(runs.attach, { ...input, id: "desktop-abc123" })).toEqual({ session });
    expect(ran).toHaveLength(1);
    expect(aborted).toEqual([]);
    finish();
    await new Promise((done) => setTimeout(done, 0));
    expect(grants.allows(ran[0]?.grant ?? "", "rog")).toBe(false);
    await expect(call(routes(root, false, ["programs"], fake).attach, { ...input, id: "desktop-abc123" })).rejects.toThrow("not connected");
});

// A job: a command that runs here, does its work on one computer and ends. The computer cannot say how it goes, so this
// sandbox does, among that computer's runs, whether or not its agent answers.
test("a job runs in a terminal with its computer's grant, is listed there as it works, and then says how it ended", async () => {
    const root = workspace();
    mkdirSync(join(root, "quiet", STATE_DIR));
    writeFileSync(join(root, "quiet", RUN_TARGETS_FILE), JSON.stringify({ targets: [{ name: "install", command: "python3 install.py", device: "rog" }] }));
    const grants = createRunGrants();
    const { fake, ran, aborted, finish } = runner();
    const runs = routes(root, false, [], fake, grants);
    const input = { repo: "quiet", target: "install", device: "rog" };
    const listed = async () => await call<{ runs: DeviceRun[]; terminals: unknown[] }>(runs.active, { device: "rog" });
    const settle = () => new Promise((done) => setTimeout(done, 0));

    await expect(call(runs.start, { ...input, device: "omen" })).rejects.toThrow('does its work on "rog", not on "omen"');
    const { session } = await call<{ session: string }>(runs.start, input);
    expect(ran).toEqual([{ session, command: "devices run install --device rog --attach", cwd: join(root, "quiet"), grant: expect.any(String) }]);
    expect(grants.allows(ran[0]?.grant ?? "", "rog")).toBe(true);
    expect(await listed()).toEqual({
        runs: [{ device: "rog", id: expect.any(String), name: "install", state: "running", said: "", startedAt: expect.any(String), repo: "quiet", ports: [] }],
        terminals: [{ repo: "quiet", target: "install", session }],
    });
    expect((await call<{ runs: unknown[] }>(runs.active, { device: "omen" })).runs).toEqual([]);

    finish(1, "sending\n10%\r90%\n\u001b[31mfailed: the PC does not answer\u001b[0m\n\n");
    await settle();
    const [failed] = (await listed()).runs;
    expect(failed).toMatchObject({ state: "ended", exitCode: 1, said: "failed: the PC does not answer", endedAt: expect.any(String) });
    expect((await listed()).terminals).toEqual([]);
    const log = await call<{ lines: string[]; total: number }>(runs.output, { device: "rog", id: failed?.id, lines: 200 });
    expect(log.lines).toEqual(["sending", "90%", "failed: the PC does not answer"]);
    // A reader that has it all is sent nothing again.
    expect(await call(runs.output, { device: "rog", id: failed?.id, since: log.total, lines: 200 })).toMatchObject({ lines: [], total: log.total });

    // Run again takes its place; stopped, it leaves nothing to say.
    await call(runs.start, input);
    expect((await listed()).runs).toMatchObject([{ state: "running" }]);
    expect(await call(runs.stop, { ...input, id: failed?.id })).toEqual({ stopped: [{ id: expect.any(String), text: "Stopped install." }] });
    expect(aborted).toEqual([session]);
    expect((await listed()).runs).toEqual([]);
});

// It calls this daemon as an app of the same file does, whose door Start hands out: that is how a job starts a CI run
// through the sandbox's own connection. What is carried to a computer never holds it.
test("a job is handed the daemon's address and its token, also one whose work is on no computer; a build for a computer is not", async () => {
    const root = workspace();
    mkdirSync(join(root, "quiet", STATE_DIR));
    writeFileSync(join(root, "quiet", RUN_TARGETS_FILE), JSON.stringify({ targets: [{ name: "publish", command: "node publish.mjs", device: SANDBOX_JOB_DEVICE }] }));
    const handed: (Readonly<Record<string, string>> | undefined)[] = [];
    const { fake } = runner();
    const spy: TerminalRunner = { ...fake, tryRun: (session, command, options) => (handed.push(options.env), fake.tryRun(session, command, options)) };
    const runs = routes(root, true, ["programs"], spy);

    const { session } = await call<{ session: string }>(runs.start, { repo: "quiet", target: "publish", device: SANDBOX_JOB_DEVICE });
    expect(handed[0]).toMatchObject({ INTENTIC_DAEMON: "http://127.0.0.1:8787", INTENTIC_PANEL_TOKEN: "panel-secret", INTENTIC_RUN_REPO: "quiet" });
    expect(await call(runs.active, { device: SANDBOX_JOB_DEVICE })).toMatchObject({
        runs: [{ name: "publish", state: "running" }],
        terminals: [{ repo: "quiet", target: "publish", session }],
    });

    await call(runs.start, { repo: "app", target: "desktop", device: "rog" });
    expect(Object.keys(handed[1] ?? {}).toSorted()).toEqual(["INTENTIC_RUN_GRANT", "INTENTIC_RUN_REPO"]);
});
