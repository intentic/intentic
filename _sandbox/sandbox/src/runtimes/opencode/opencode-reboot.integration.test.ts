import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { readFileSync } from "node:fs";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createOpenCodeService, type OpenCodeGeminiConfig, type OpenCodeService } from "./opencode.js";
import type { OpenCodeConfig } from "./opencode-config.js";
import { processAlive, type ServedServer, type ServeRequest } from "./opencode-serve.js";
import { opt } from "../../opt.js";
import { eventSubscription } from "./testing/opencode-events.testing.js";

// The service's lifecycle against real processes: a child stands in for `opencode serve`, handed back as the real spawn
// hands back its own, so the service's exit wait, its grace kill and its exit listener all meet a real process. The client is a fake
// whose one event stream connects at once and stays open; the fake-only lifecycle is opencode.test.ts.

// The service's data root: never created, since the spawn is a fake and the catalog file boot looks for is absent.
const XDG = "/nonexistent/opencode-env/xdg";

const linuxPid = requires(process.platform === "linux", "Linux /proc for the service-owned server PID");

// Bun's spawn can return a moment before the child runs its program, while /proc still shows the environment and the
// signal dispositions of the process it was forked from. Holding the stand-in's spawn until `sleep` runs means a
// shell's `trap` is installed before the service can signal it; synchronously, since nothing may run between the spawn
// and the hand-back.
const runningSleep = (pid: number): void => {
    const deadline = Date.now() + 5_000;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (Date.now() < deadline) {
        try {
            if (readFileSync(`/proc/${String(pid)}/cmdline`, "utf8").split("\0")[0] === "sleep") {
                return;
            }
        } catch {
            // allow(silent-catch): not listed yet, so asked again after the pause
        }
        Atomics.wait(pause, 0, 0, 1);
    }
};

const ended = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;

const killOwned = async (child: ChildProcess): Promise<void> => {
    if (ended(child)) {
        return;
    }
    const exited = Promise.withResolvers<void>();
    child.once("exit", () => exited.resolve());
    child.kill("SIGKILL");
    await exited.promise;
};

const CONNECTED: OpenCodeEvent = { id: "evt_connected", type: "server.connected", data: {} };

// A client whose server-wide stream says it is connected and then stays open until the service closes it: the service
// needs nothing else from a client to boot.
const connectedClient = (): OpenCodeClient =>
    unstubbed<OpenCodeClient>("opencode client", {
        event: unstubbed<OpenCodeClient["event"]>("opencode client.event", {
            subscribe: eventSubscription((options) =>
                (async function* () {
                    yield CONNECTED;
                    const signal = options?.signal;
                    if (signal !== undefined && !signal.aborted) {
                        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
                    }
                })()),
        }),
    });

interface StandIn {
    readonly child: ChildProcess;
    readonly request: ServeRequest;
    readonly config: OpenCodeConfig;
}

// What `opencode serve` would be for the service: a real child handed back as the served process (its pid, its exit,
// a kill through its handle), its exit reported to `onExit` listeners as the real spawn reports it. `close` and `kill`
// are the test's: what the server does on SIGTERM, and on the grace kill, is what each scenario is about.
const standInServer = (
    request: ServeRequest,
    script: readonly string[],
    close: (child: ChildProcess) => void,
    kill: (child: ChildProcess, signal: NodeJS.Signals) => void = (child, signal) => void child.kill(signal),
) => {
    const [program = "sleep", ...args] = script;
    const child = spawnChild(program, args, { stdio: "ignore" });
    runningSleep(child.pid ?? 0);
    const exited = new Promise<void>((resolve) => (ended(child) ? resolve() : child.once("exit", () => resolve())));
    const summary = (): string => `OpenCode's server exited (${child.signalCode ?? `code ${String(child.exitCode)}`}).`;
    // SAFETY: the service writes OPENCODE_CONFIG_CONTENT as the JSON of the OpenCodeConfig it built (serverConfig).
    const config = JSON.parse(request.env["OPENCODE_CONFIG_CONTENT"] ?? "") as OpenCodeConfig;
    const standIn: StandIn = { child, request, config };
    return {
        standIn,
        served: {
            url: `http://127.0.0.1:${String(child.pid ?? 0)}`,
            headers: { authorization: "Basic stand-in" },
            process: child.pid === undefined ? undefined : { pid: child.pid, exited, kill: (signal) => kill(child, signal) },
            close: () => close(child),
            onExit: (listener) => {
                if (ended(child)) {
                    listener(summary());
                } else {
                    child.once("exit", () => listener(summary()));
                }
            },
        } satisfies ServedServer,
    };
};

const services: OpenCodeService[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
    await Promise.all(children.splice(0).map(killOwned));
    await Promise.all(services.splice(0).map((service) => service.stop()));
});

// The service with stand-in servers: `sleep 60` by default, closed by SIGTERM unless the scenario says otherwise.
const standInRuntime = (
    options: {
        readonly gemini?: OpenCodeGeminiConfig;
        readonly script?: readonly string[];
        readonly close?: (child: ChildProcess, index: number) => void;
        readonly kill?: (child: ChildProcess, signal: NodeJS.Signals, index: number) => void;
        readonly beforeSpawn?: (index: number) => void;
    } = {},
) => {
    const standIns: StandIn[] = [];
    const service = createOpenCodeService(XDG, {
        ...opt("gemini", options.gemini),
        spawnServer: async (request) => {
            const index = standIns.length;
            options.beforeSpawn?.(index);
            const { served, standIn } = standInServer(
                request,
                options.script ?? ["sleep", "60"],
                (child) => (options.close === undefined ? child.kill("SIGTERM") : options.close(child, index)),
                options.kill === undefined ? undefined : (child, signal) => options.kill?.(child, signal, index),
            );
            standIns.push(standIn);
            children.push(standIn.child);
            return served;
        },
        makeClient: connectedClient,
    });
    services.push(service);
    const child = (index: number): ChildProcess => {
        const standIn = standIns[index];
        if (standIn === undefined) {
            throw new Error(`the service spawned ${String(standIns.length)} servers, not ${String(index + 1)}`);
        }
        return standIn.child;
    };
    return { service, standIns, child };
};

const OLD_MODEL = { id: "claude-opus-4-6-thinking", inputModalities: ["text", "image"] } as const;
const NEW_MODEL = { id: "claude-opus-5-5-high", inputModalities: ["text", "image"] } as const;
const NEW_SELECTION = { providerID: OPENCODE_GEMINI_PROVIDER, modelID: NEW_MODEL.id };
const geminiModel = (id: string) => ({ name: id, capabilities: { tools: true, input: ["text", "image"], output: ["text"] } });

// The OOM killer took `opencode serve` and the daemon kept handing out its client, so every Gemini turn after failed on
// a bare "fetch failed" until a restart. The real spawn reports the exit; the service must forget the server on it.
test.skipIf(!linuxPid.runs)(linuxPid.title("a server that died under a booted client is booted afresh by the next call"), async () => {
    const fake = standInRuntime();
    const first = await fake.service.client();
    expect(await fake.service.client()).toBe(first);
    expect(fake.standIns).toHaveLength(1);

    await killOwned(fake.child(0));
    expect(processAlive(fake.child(0).pid ?? 0)).toBe(false);

    const next = await fake.service.client();
    expect(next).not.toBe(first);
    expect(fake.standIns).toHaveLength(2);
    expect(processAlive(fake.child(1).pid ?? 0)).toBe(true);
});

// A stopped server's close signals but does not wait for the exit. The first child stays alive until the test ends it, so
// a replacement must neither spawn while it runs nor let a raw client probe boot a different catalog in the meantime.
test.skipIf(!linuxPid.runs)(
    linuxPid.title("catalog replacement waits for its owned process to exit and raw probes share its exact snapshot"),
    async () => {
        const closing = Promise.withResolvers<void>();
        const probe = Promise.withResolvers<OpenCodeClient>();
        const models = jest.fn<OpenCodeGeminiConfig["models"]>().mockResolvedValue([OLD_MODEL]);
        const alive: boolean[] = [];
        const fake = standInRuntime({
            gemini: { baseUrl: "http://127.0.0.1:8789", token: "test", models },
            close: (child, index) => {
                // Only the refresh closes the first server: a raw client call made right then must wait for the
                // replacement rather than boot a catalog of its own.
                if (index === 0) {
                    probe.resolve(fake.service.client());
                    closing.resolve();
                } else {
                    child.kill("SIGTERM");
                }
            },
            beforeSpawn: (index) => {
                if (index > 0) {
                    alive.push(processAlive(fake.child(0).pid ?? 0));
                }
            },
        });
        const previous = await fake.service.client();
        models.mockClear();
        // Another discovery would still list the old rows: every caller must share this replacement's exact read.
        models.mockResolvedValueOnce([OLD_MODEL, NEW_MODEL]);

        const acquiring = fake.service.acquire(NEW_SELECTION);
        await closing.promise;
        expect(processAlive(fake.child(0).pid ?? 0)).toBe(true);
        expect(fake.standIns).toHaveLength(1);

        await killOwned(fake.child(0));
        const lease = await acquiring;

        expect(await probe.promise).toBe(lease.client);
        expect(lease.client).not.toBe(previous);
        expect(fake.standIns).toHaveLength(2);
        // The replacement spawned only once the first was gone.
        expect(alive).toEqual([false]);
        expect(models).toHaveBeenCalledTimes(1);
        expect(fake.standIns[1]?.config.providers?.[OPENCODE_GEMINI_PROVIDER]?.models).toEqual({
            [OLD_MODEL.id]: geminiModel(OLD_MODEL.id),
            [NEW_MODEL.id]: geminiModel(NEW_MODEL.id),
        });
        lease.release();
    },
);

test.skipIf(!linuxPid.runs)(linuxPid.title("a timed-out shutdown stays retryable without spawning onto the still-running process"), async () => {
    const models = jest.fn<OpenCodeGeminiConfig["models"]>().mockResolvedValue([OLD_MODEL]);
    // The first server ignores its close and outlives its grace kill, as one stuck in its own shutdown would.
    const closing = Promise.withResolvers<void>();
    const fake = standInRuntime({
        gemini: { baseUrl: "http://127.0.0.1:8789", token: "test", models },
        close: (child, index) => {
            if (index > 0) {
                child.kill("SIGTERM");
            } else {
                closing.resolve();
            }
        },
        kill: (child, signal, index) => {
            if (index > 0) {
                child.kill(signal);
            }
        },
    });
    try {
        await fake.service.client();
        models.mockResolvedValue([OLD_MODEL, NEW_MODEL]);
        // The stop's ten-second bound passes on the fake clock; the stand-in itself runs on, as the real one would.
        jest.useFakeTimers();
        const failure = "OpenCode's previous runtime has not finished stopping. Retry once it exits.";
        // Read as settled values: bun's `expect(...).rejects` runs the real event loop until the promise settles, which
        // a fake clock nobody has moved yet never lets happen.
        const outcome = (promise: Promise<unknown>): Promise<string> =>
            promise.then(
                () => "settled without failing",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );

        const refreshed = outcome(fake.service.acquire(NEW_SELECTION));
        // The close is where the stop's wait begins, and so where its clock starts.
        await closing.promise;
        await advanceTimersByTimeAsync(10_000);
        expect(await refreshed).toBe(failure);
        // The next call waits for the same process again, bounded the same way, rather than spawning beside it.
        const called = outcome(fake.service.client());
        await advanceTimersByTimeAsync(10_000);
        expect(await called).toBe(failure);
        expect(processAlive(fake.child(0).pid ?? 0)).toBe(true);
        expect(fake.standIns).toHaveLength(1);

        jest.useRealTimers();
        await killOwned(fake.child(0));
        const retry = await fake.service.acquire(NEW_SELECTION);

        expect(fake.standIns).toHaveLength(2);
        expect(Object.keys(fake.standIns[1]?.config.providers?.[OPENCODE_GEMINI_PROVIDER]?.models ?? {})).toEqual([OLD_MODEL.id, NEW_MODEL.id]);
        retry.release();
    } finally {
        jest.useRealTimers();
    }
});

// On CI the real server ran the signal handlers it had installed on SIGTERM and stayed up, so every stop timed out and
// nothing could boot again. A stand-in that ignores SIGTERM outright is the same server to the service, and the grace
// kill reaches it through the service's own handle on it.
test.skipIf(!linuxPid.runs)(
    linuxPid.title("a server that outlives SIGTERM is killed after the grace, and the next call boots afresh"),
    async () => {
        // An ignored signal stays ignored across exec, so `sleep` keeps the shell's pid and its deafness to SIGTERM.
        const fake = standInRuntime({ script: ["sh", "-c", "trap '' TERM; exec sleep 60"] });
        await fake.service.client();
        const first = fake.child(0);
        const exited = new Promise<NodeJS.Signals | null>((resolve) => first.once("exit", (_code, signal) => resolve(signal)));

        await fake.service.stop();

        expect(await exited).toBe("SIGKILL");
        await fake.service.client();
        expect(fake.standIns).toHaveLength(2);
    },
    // A hang bound, far above the three-second grace the stop waits out before its kill.
    30_000,
);
