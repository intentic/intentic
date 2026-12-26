import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import * as fsOriginal from "@intentic/base/fs";
import type { Logger } from "pino";
import * as workloadOriginal from "../../workload/workload-class.js";
import * as processGroupOriginal from "../../workload/process-group.js";
import * as installedOriginal from "../../capabilities/extension-inventory/installed-extensions.js";
import type { ExtensionHost, InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import * as listenerOriginal from "../listener/listener-state.js";
import { BACKEND_LISTENING_LINE, type BackendReload } from "./backend-host-config.js";

// The supervisor's converges racing each other and stop(), with the host, its port and its /health faked: which host
// runs, and when a wait ends, is decided at the awaits between them, which a real spawn is too slow to hit on purpose.

const root = mkdtempSync(join(tmpdir(), "backend-supervisor-"));
const extension: InstalledExtension = {
    id: "acme.echo",
    dir: join(root, "acme.echo"),
    manifest: ExtensionManifestSchema.parse({ publisher: "acme", name: "echo", version: "1.0.0", engines: { intentic: "^2.1.0" }, server: "server.js" }),
    source: "workspace",
    enabled: true,
};

// A host process that runs until told it died: killGroup is faked too, so a kill alone ends nothing, as with a host
// wedged in an extension's code for the length of the kill's grace. It says it listens at once unless `silent`, as a host
// whose activations all returned does (backend-host-main.ts); a silent one is hung in an activation.
type FakeHost = ChildProcess & { exitCode: number | null; stdout: PassThrough };
let silent = false;
const fakeHost = (): FakeHost => {
    const stdout = new PassThrough();
    if (!silent) {
        stdout.write(`${BACKEND_LISTENING_LINE} 41000\n`);
    }
    return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, stdout, stderr: null, pid: undefined }) as unknown as FakeHost;
};
const die = (host: FakeHost): void => {
    host.exitCode = 1;
    host.emit("exit", 1, null);
};

const hosts: FakeHost[] = [];
const spawnAs = jest.fn((): FakeHost => {
    const host = fakeHost();
    hosts.push(host);
    return host;
});
const freePort = jest.fn(async (): Promise<number> => 41_000);
const killGroup = jest.fn();
const enabledExtensions = jest.fn(async (): Promise<InstalledExtension[]> => [extension]);

jest.doMock("../../workload/workload-class.js", () => ({ ...workloadOriginal, spawnAs: () => spawnAs() }));
jest.doMock("@intentic/base/fs", () => ({ ...fsOriginal, freePort: () => freePort() }));
jest.doMock("../../workload/process-group.js", () => ({ ...processGroupOriginal, killGroup: (child: ChildProcess) => killGroup(child) }));
jest.doMock("../../capabilities/extension-inventory/installed-extensions.js", () => ({ ...installedOriginal, enabledExtensions: () => enabledExtensions() }));
jest.doMock("../listener/listener-state.js", () => ({
    ...listenerOriginal,
    listenerOwnershipOf: async () => ({ owners: new Map(), refused: new Map() }),
}));

// Loaded after the mocks: jest.mock binds at this point, and a static import would have already evaluated the graph.
const { createExtensionBackend } = await import("./backend-supervisor.js");
const { heldTarget } = await import("./extension-mcp.js");
const { registerPresence } = await import("../../system/presence.js");

const healthy = (): Promise<Response> => Promise.resolve(Response.json({ ok: true, extensions: [{ id: extension.id, state: "running" }] }));
const refused = (): Promise<Response> => Promise.reject(new Error("connect ECONNREFUSED"));

const backends: ReturnType<typeof createExtensionBackend>[] = [];
const backendOf = (healthTimeoutMs = 60_000): ReturnType<typeof createExtensionBackend> => {
    const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;
    const backend = createExtensionBackend(() => ({ workspace: { root } }) as ExtensionHost, 0, logger, { healthTimeoutMs });
    backends.push(backend);
    return backend;
};

beforeEach(() => {
    hosts.length = 0;
    silent = false;
    spawnAs.mockClear();
    freePort.mockReset();
    freePort.mockImplementation(async () => 41_000);
    killGroup.mockReset();
    enabledExtensions.mockReset();
    enabledExtensions.mockImplementation(async () => [extension]);
    stubGlobal("fetch", jest.fn(healthy));
});

afterEach(() => {
    for (const backend of backends.splice(0)) {
        backend.stop();
    }
    jest.useRealTimers();
    unstubAllGlobals();
});

test("a stop while a converge waits for its port spawns no host behind it", async () => {
    const port = Promise.withResolvers<number>();
    freePort.mockImplementationOnce(() => port.promise);
    const backend = backendOf();
    const starting = backend.start();
    await waitFor(() => expect(freePort).toHaveBeenCalledTimes(1));

    backend.stop();
    port.resolve(41_000);
    await starting;
    // Spawned after stop(), the host would have been nobody's: stop() had already killed what it knew of.
    expect(spawnAs).not.toHaveBeenCalled();
    expect(backend.status()).toEqual({ state: "stopped", extensions: [] });
});

test("a converge superseded while it waits for its port leaves the newer one's host as the only one", async () => {
    const firstPort = Promise.withResolvers<number>();
    freePort.mockImplementationOnce(() => firstPort.promise).mockImplementationOnce(async () => 42_000);
    const backend = backendOf();
    const first = backend.start();
    await waitFor(() => expect(freePort).toHaveBeenCalledTimes(1));

    await backend.start();
    expect(backend.proxyTarget()?.port).toBe(42_000);
    firstPort.resolve(41_000);
    await first;
    // The first converge's host would have replaced the second's in `host`, leaving that one running unowned.
    expect(spawnAs).toHaveBeenCalledTimes(1);
    expect(backend.proxyTarget()?.port).toBe(42_000);
    expect(backend.status().state).toBe("running");
});

test("a stop ends the wait on /health at once, cutting the probe in flight", async () => {
    jest.useFakeTimers();
    // A host that takes the connection and never answers, the way one hung in an extension's activation does.
    const probes: AbortSignal[] = [];
    stubGlobal(
        "fetch",
        jest.fn((_url: string, init: RequestInit) => {
            const signal = init.signal as AbortSignal;
            probes.push(signal);
            return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        }),
    );
    const backend = backendOf();
    let settled = false;
    const starting = backend.start().then(() => {
        settled = true;
    });
    await waitFor(() => expect(probes).toHaveLength(1));

    backend.stop();
    // No timer moves: the stop alone ends the wait, where it used to poll on until the host's exit or the health timeout.
    await waitFor(() => expect(settled).toBe(true));
    await starting;
    expect(probes[0]?.aborted).toBe(true);
    expect(probes).toHaveLength(1);
    expect(backend.status()).toEqual({ state: "stopped", extensions: [] });
});

test("a converge stopped while it reads the extensions does not report that read failing", async () => {
    const reading = Promise.withResolvers<InstalledExtension[]>();
    enabledExtensions.mockImplementationOnce(() => reading.promise);
    const backend = backendOf();
    const starting = backend.start();
    expect(enabledExtensions).toHaveBeenCalledTimes(1);

    backend.stop();
    reading.reject(new Error("settings unreadable"));
    await starting;
    expect(backend.status()).toEqual({ state: "stopped", extensions: [] });
});

test("two retries scheduled before either fires leave one, and stop() leaves none", async () => {
    jest.useFakeTimers();
    const backend = backendOf(100);
    await backend.start();
    expect(hosts).toHaveLength(1);

    // The next converge's read is held until the running host has died under it, which schedules the first retry.
    const reading = Promise.withResolvers<InstalledExtension[]>();
    enabledExtensions.mockImplementationOnce(() => reading.promise);
    backend.restart();
    await advanceTimersByTimeAsync(300);
    expect(enabledExtensions).toHaveBeenCalledTimes(2);
    die(hosts[0]!);
    // The host it spawns in place never answers, so it is killed and the second retry scheduled.
    stubGlobal("fetch", jest.fn(refused));
    reading.resolve([extension]);
    await waitFor(() => expect(hosts).toHaveLength(2));
    await advanceTimersByTimeAsync(500);
    expect(backend.status()).toMatchObject({ state: "error", detail: expect.stringContaining("did not become healthy") });

    backend.stop();
    await advanceTimersByTimeAsync(60_000);
    // A converge starting reads the extensions first: the first retry, overwritten rather than cleared, used to fire
    // here, after stop(), and go on to spawn a host.
    expect(enabledExtensions).toHaveBeenCalledTimes(2);
});

test.each([
    // Never asked /health: the listening line is the only thing waited on. Every backend waits behind an activation
    // that never returns, so the host is killed rather than left holding /x at 503.
    ["never says it listens", "the backend host did not become healthy within 1s", async () => await advanceTimersByTimeAsync(1_000)],
    ["dies on arrival", "the backend host exited (1)", async () => die(hosts[0]!)],
])("a host that %s says so, and the retry it scheduled brings the next one up", async (_what, detail, end) => {
    jest.useFakeTimers();
    silent = true;
    const probes = jest.fn(healthy);
    stubGlobal("fetch", probes);
    const backend = backendOf(1_000);
    const starting = backend.start();
    await waitFor(() => expect(hosts).toHaveLength(1));
    expect(backend.status().state).toBe("starting");
    await end();
    await starting;
    expect(backend.status()).toMatchObject({ state: "error", detail });
    expect(backend.proxyTarget()).toBeUndefined();
    expect(probes).not.toHaveBeenCalled();
    expect(killGroup).toHaveBeenCalledTimes(hosts[0]!.exitCode === null ? 1 : 0);

    // Nothing calls restart(): the retry alone finds whatever was wrong put right.
    silent = false;
    // The ladder's first wait is anywhere from one second to two.
    await advanceTimersByTimeAsync(2_000);
    await waitFor(() => expect(backend.status().state).toBe("running"));
    expect(hosts).toHaveLength(2);
});

test("the host's listening line is what ends the wait, lets go of a request held for it, and every state move is heard", async () => {
    silent = true;
    const probes = jest.fn(healthy);
    stubGlobal("fetch", probes);
    const backend = backendOf();
    let answered: unknown;
    const held = heldTarget(backend, new AbortController().signal).then((target) => (answered = target));
    const moves: string[] = [];
    const unsubscribe = backend.onStateChange(() => moves.push(backend.status().state));
    const starting = backend.start();
    await waitFor(() => expect(hosts).toHaveLength(1));
    expect(probes).not.toHaveBeenCalled();
    expect(answered).toBeUndefined();

    hosts[0]!.stdout.write(`${BACKEND_LISTENING_LINE} 41000\n`);
    await starting;
    expect(backend.status().state).toBe("running");
    // One /health once it listens (the deep ask beside it is the sweep's first, which follows becoming healthy).
    expect(probes.mock.calls.filter((call: unknown[]) => !String(call[0]).includes("deep=1"))).toHaveLength(1);
    expect(moves.slice(0, 2)).toEqual(["starting", "running"]);
    unsubscribe();
    await held;
    expect(answered).toEqual({ port: 41_000, hostToken: expect.any(String) });
});

test("the health sweep runs only while an editor is connected, at once when one connects", async () => {
    jest.useFakeTimers();
    const probes = jest.fn(healthy);
    stubGlobal("fetch", probes);
    const backend = backendOf();
    await backend.start();
    const deep = (): number => probes.mock.calls.filter((call: unknown[]) => String(call[0]).includes("deep=1")).length;
    // The first deep ask follows the host becoming healthy; nobody is connected, so no timer asks again.
    const afterStart = deep();
    await advanceTimersByTimeAsync(5 * 60_000);
    expect(deep()).toBe(afterStart);

    // SAFETY: presence reads only the caller's email, tier, name and picture; the rest of a Caller is no part of this test.
    const leave = registerPresence("tab-1", { email: "owner@example.com", tier: "owner" } as Parameters<typeof registerPresence>[1]);
    await waitFor(() => expect(deep()).toBe(afterStart + 1));
    await advanceTimersByTimeAsync(30_000);
    expect(deep()).toBe(afterStart + 2);

    leave();
    await advanceTimersByTimeAsync(5 * 60_000);
    expect(deep()).toBe(afterStart + 2);
});

// (2026-12-24) A resume leaves the host running what it already ran, over sockets that died: nothing changed, and yet it
// starts over.
test("a respawn replaces a host nothing changed about, holds requests meanwhile, and starts nothing that was stopped", async () => {
    const backend = backendOf();
    await backend.start();
    expect(spawnAs).toHaveBeenCalledTimes(1);
    const respawned = backend.respawn();
    expect(backend.proxyTarget()).toBeUndefined();
    expect(backend.status().state).toBe("starting");
    await respawned;
    expect(killGroup).toHaveBeenCalledWith(hosts[0]);
    expect(spawnAs).toHaveBeenCalledTimes(2);
    expect(backend.status().state).toBe("running");
    // The old host's death, seen late, is not the new one's.
    die(hosts[0]!);
    expect(backend.status().state).toBe("running");

    backend.stop();
    await backend.respawn();
    expect(spawnAs).toHaveBeenCalledTimes(2);
});

// The host applies a reload it was sent whether or not anyone still wants it, so the converge that supersedes one must
// compare against what the host really runs, and move it back.
test("a reload the host took for a superseded converge is recorded, so the newer converge moves the host back to what is wanted", async () => {
    jest.useFakeTimers();
    const updated = { ...extension, dir: join(root, "acme.echo-v2") };
    let enabled = extension;
    enabledExtensions.mockImplementation(async () => [enabled]);
    // Each reload the host was sent, answered once the backend's activate would return.
    const reloads: { dir: string | undefined; answer: PromiseWithResolvers<void> }[] = [];
    stubGlobal(
        "fetch",
        jest.fn(async (url: string, init?: RequestInit) => {
            if (url.endsWith("/reload")) {
                const reload = { dir: (JSON.parse(String(init?.body)) as BackendReload).extensions[0]?.dir, answer: Promise.withResolvers<void>() };
                reloads.push(reload);
                await reload.answer.promise;
            }
            return Response.json({ ok: true, extensions: [{ id: extension.id, state: "running", reloadable: true }] });
        }),
    );
    const backend = backendOf();
    await backend.start();

    // The owner updates the extension, and rolls it back while the update's activate is still running.
    enabled = updated;
    backend.restart();
    await advanceTimersByTimeAsync(300);
    await waitFor(() => expect(reloads).toHaveLength(1));
    enabled = extension;
    backend.restart();
    await advanceTimersByTimeAsync(300);
    // Its converge reads the disk before it waits on the reload: reads of the test's own let it get there. A machine
    // too slow for that only proves less.
    for (let turn = 0; turn < 100; turn++) {
        await readFile(import.meta.path);
    }
    expect(reloads.map(({ dir }) => dir)).toEqual([updated.dir]);

    // The update lands on the host all the same, so the rollback reloads it back.
    reloads[0]!.answer.resolve();
    await waitFor(() => expect(reloads.map(({ dir }) => dir)).toEqual([updated.dir, extension.dir]));
    reloads[1]!.answer.resolve();
    await waitFor(() => expect(backend.status().state).toBe("running"));

    // A later converge on the same set reads it as running, rightly now, and sends nothing.
    backend.restart();
    await advanceTimersByTimeAsync(300);
    expect(enabledExtensions).toHaveBeenCalledTimes(4);
    expect(reloads).toHaveLength(2);
    expect(hosts).toHaveLength(1);
});

// (2026-12-25) A converge that read the manifest before an update's swap and the bundle after it hands the host the new
// code with the old declarations, which its activation refuses. The converge after the swap reads the same bundle, so
// only the declarations tell the two apart.
test("a converge that finds only the declared watch kinds or app source moved replaces the backend", async () => {
    jest.useFakeTimers();
    const declaring = (contributes: object): InstalledExtension => ({
        ...extension,
        manifest: ExtensionManifestSchema.parse({ ...extension.manifest, contributes }),
    });
    const watch = { id: "due", label: "Due", description: "Something is due.", sentence: "{what} is due", fields: [{ key: "what", label: "What" }] };
    const backend = backendOf();
    await backend.start();
    expect(hosts).toHaveLength(1);

    enabledExtensions.mockImplementation(async () => [declaring({ watchKinds: [watch] })]);
    backend.restart();
    await advanceTimersByTimeAsync(300);
    await waitFor(() => expect(hosts).toHaveLength(2));
    await waitFor(() => expect(backend.status().state).toBe("running"));

    enabledExtensions.mockImplementation(async () => [declaring({ watchKinds: [watch], appSources: { label: "Echo apps" } })]);
    backend.restart();
    await advanceTimersByTimeAsync(300);
    await waitFor(() => expect(hosts).toHaveLength(3));
});
