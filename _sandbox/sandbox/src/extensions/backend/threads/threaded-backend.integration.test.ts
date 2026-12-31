import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { createApp } from "../../../app.js";
import { extensionProcessKey } from "../../../capabilities/extension-dirs.js";
import type { Services } from "../../../composition.js";
import { testConfig } from "../../../env.config.testing.js";
import { services } from "../../../harness/route-services.testing.js";
import { createServiceProcesses, type ServiceProcesses } from "../../../processes/service-processes.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { startAllExtensionProcesses } from "../../extension-processes.js";
import { bakedExtensions, writeExtension } from "../../extensions-slice.testing.js";
import type { ExtensionBackend } from "../backend-supervisor.js";
import { hostEntry, serving } from "./extension-host.testing.js";
import { createThreadedBackend, type ThreadedBackendOptions } from "./threaded-backend.js";

// The daemon's side of the rebuilt host against the real one: what of a fault outlives a restart, what the Extensions list
// says of it, how the owner starts it again, a declared process run beside the backends, and the way back to today's.

interface Daemon {
    readonly svc: Services;
    readonly backend: ExtensionBackend;
    readonly processes: ServiceProcesses;
    readonly warned: string[];
    readonly get: (path: string) => Promise<string>;
    readonly row: (id: string) => Promise<ExtensionSummary | undefined>;
    readonly stop: () => void;
}

const running: Daemon[] = [];
afterEach(() => {
    for (const daemon of running.splice(0)) {
        daemon.stop();
    }
});

const historyRoot = (): string => mkdtempSync(join(tmpdir(), "threaded-history-"));

const daemonOf = async (extensionsDir: string, history: string, options?: ThreadedBackendOptions): Promise<Daemon> => {
    const root = mkdtempSync(join(tmpdir(), "threaded-work-"));
    const warned: string[] = [];
    // SAFETY: the suite's own logger, of which these three are all that is called.
    const logger = { info: () => {}, warn: (...said: unknown[]) => void warned.push(JSON.stringify(said)), error: console.error, debug: () => {} } as unknown as Services["logger"];
    const holder: { current?: Services } = {};
    const served = (): Services => {
        if (holder.current === undefined) {
            throw new Error("asked before it was composed");
        }
        return holder.current;
    };
    const backend = createThreadedBackend(served, 0, logger, options ?? { command: { file: "node", args: [await hostEntry()] } });
    const processes = createServiceProcesses(join(history, "logs", "services"), logger);
    if (backend.processes !== undefined) {
        processes.hostOn(backend.processes);
    }
    const svc = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, extensionsDir, historyRoot: history },
        extensionBackend: backend,
        serviceProcesses: processes,
    });
    holder.current = svc;
    const app = createApp(svc);
    const daemon: Daemon = {
        svc,
        backend,
        processes,
        warned,
        get: async (path) => {
            const answer = await app.request(`http://sandbox.test/x/${path}`);
            const body = await answer.text();
            return answer.ok ? body : `${String(answer.status)} ${body}`;
        },
        row: async (id) => ((await (await app.request("http://sandbox.test/extensions")).json()) as { extensions: ExtensionSummary[] }).extensions.find((each) => each.id === id),
        stop: () => {
            processes.stopAll();
            backend.stop();
        },
    };
    running.push(daemon);
    await Promise.all([startAllExtensionProcesses(svc), backend.start()]);
    return daemon;
};

const post = async ({ svc }: Daemon, path: string): Promise<number> => (await createApp(svc).request(`http://sandbox.test${path}`, { method: "POST" })).status;

test("one that looped is out of the shared thread after a restart too, until its code changes", async () => {
    const baked = bakedExtensions({ good: { server: "server.mjs" }, bad: { server: "server.mjs" } });
    await writeFile(join(baked, "good", "server.mjs"), serving({}));
    await writeFile(join(baked, "bad", "server.mjs"), serving({ loop: "for (;;) {}" }));
    const history = historyRoot();
    const first = await daemonOf(baked, history);
    expect((await first.row("acme.bad"))?.backend).toEqual({ state: "running", runsIn: "pool" });
    expect(await first.get("acme.bad/loop")).toContain("503");
    const moved: NonNullable<ExtensionSummary["backend"]> = { state: "running", runsIn: "thread", movedOut: { at: expect.any(String), why: expect.stringContaining("kept its thread busy") } };
    await waitFor(async () => expect((await first.row("acme.bad"))?.backend).toEqual(moved), SETTLES);
    // The shared thread is started again for the other, which may be a moment behind.
    await waitFor(async () => expect((await first.row("acme.good"))?.backend).toEqual({ state: "running", runsIn: "pool" }), SETTLES);
    await waitFor(async () => expect(await readFile(join(history, "extension-homes.json"), "utf8")).toContain("acme.bad"), SETTLES);
    first.stop();

    const second = await daemonOf(baked, history);
    expect((await second.row("acme.bad"))?.backend).toEqual(moved);
    await writeFile(join(baked, "bad", "server.mjs"), serving({ fixed: "return 'yes'" }));
    await second.backend.start();
    expect((await second.row("acme.bad"))?.backend).toEqual({ state: "running", runsIn: "pool" });
    expect(await second.get("acme.bad/fixed")).toBe("yes");
    await waitFor(async () => expect(await readFile(join(history, "extension-homes.json"), "utf8")).not.toContain("acme.bad"), SETTLES);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("one that fails on its own as well is switched off with its reason, stays off after a restart, and the owner starts it again", async () => {
    const baked = bakedExtensions({ bad: { server: "server.mjs" } });
    await writeFile(join(baked, "bad", "server.mjs"), serving({ exit: "process.exit(7)" }));
    const history = historyRoot();
    const first = await daemonOf(baked, history);
    for (let time = 0; time < 3; time += 1) {
        await waitFor(async () => expect((await first.row("acme.bad"))?.backend?.state).toBe("running"), SETTLES);
        await first.get("acme.bad/exit");
        await waitFor(async () => expect((await first.row("acme.bad"))?.backend?.state).not.toBe("running"), SETTLES).catch(() => undefined);
    }
    const off = { state: "error", detail: expect.stringContaining("process.exit(7)"), switchedOff: { at: expect.any(String), why: expect.stringContaining("process.exit(7)") } };
    await waitFor(async () => expect((await first.row("acme.bad"))?.backend).toMatchObject(off), SETTLES);
    expect(await first.get("acme.bad/ping")).toContain("switched off");
    first.stop();

    const second = await daemonOf(baked, history);
    expect((await second.row("acme.bad"))?.backend).toMatchObject(off);
    // It answers once it runs, so the list read next says so.
    expect(await post(second, "/extensions/acme.bad/start-again")).toBe(200);
    expect((await second.row("acme.bad"))?.backend?.state).toBe("running");
    expect((await second.row("acme.bad"))?.backend?.switchedOff).toBeUndefined();
    expect(await second.get("acme.bad/ping")).toBe("pong");
    expect(await post(second, "/extensions/acme.bad/start-again")).toBe(409);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

// A declared process as both of its forms: its module, and the command a sandbox without threads runs.
const GATEWAY = `
import { createServer } from "node:http";
export const startProcess = async ({ env }) => {
    console.log("up on " + env.PORT + " as " + env.INTENTIC_EXTENSION_ID);
    const server = createServer((request, response) => {
        if (request.url === "/loop") { for (;;) {} }
        if (request.url === "/stray") { Promise.reject(new Error("lost")); }
        response.end(String(process.pid));
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(Number(env.PORT), "127.0.0.1", resolve); });
    return { stop: async () => { console.log("let go"); server.close(); server.closeAllConnections(); } };
};
if (import.meta.main) { startProcess({ env: process.env }); }
`;
const gatewayManifest = { contributes: { processes: [{ name: "gateway", command: "node gateway.mjs", module: "gateway.mjs", autoStart: true }] } };

const said = async (daemon: Daemon, key: string, path: string): Promise<string> => {
    const port = await daemon.processes.listeningPortOf(key);
    return port === undefined ? "not listening" : await (await fetch(`http://127.0.0.1:${String(port)}${path}`)).text();
};

test("a declared process that is a module runs in the host, with its own log and port, and a fault of one leaves the others up", async () => {
    const baked = bakedExtensions({ one: gatewayManifest, two: gatewayManifest });
    for (const name of ["one", "two"]) {
        await writeFile(join(baked, name, "gateway.mjs"), GATEWAY);
    }
    const history = historyRoot();
    const daemon = await daemonOf(baked, history);
    const [one, two] = ["acme.one", "acme.two"].map((id) => extensionProcessKey(id, "gateway")) as [string, string];
    await waitFor(async () => expect(await daemon.processes.listeningPortOf(two)).toBeNumber(), SETTLES);
    await waitFor(async () => expect(await daemon.processes.listeningPortOf(one)).toBeNumber(), SETTLES);
    // One process for both, and not this one.
    const pid = await said(daemon, one, "/");
    expect(await said(daemon, two, "/")).toBe(pid);
    expect(pid).not.toBe(String(process.pid));
    expect(daemon.processes.statusOf(one)).toMatchObject({ state: "running", hosted: { runsIn: "pool" } });
    const log = daemon.processes.logPathOf(one);
    await waitFor(async () => expect(await readFile(log ?? "", "utf8")).toContain(`up on ${String(daemon.processes.portOf(one))} as acme.one`), SETTLES);

    void said(daemon, one, "/loop").catch(() => undefined);
    await waitFor(async () => expect((await daemon.row("acme.one"))?.processes).toEqual([{ name: "gateway", state: "running", runsIn: "thread", movedOut: { at: expect.any(String), why: expect.stringContaining("kept its thread busy") } }]), SETTLES);
    await waitFor(async () => expect(await said(daemon, one, "/")).toBe(pid), SETTLES);
    // The other was on the thread the loop held, so it comes back beside it and may be a moment later.
    await waitFor(async () => expect(await said(daemon, two, "/")).toBe(pid), SETTLES);
    expect((await daemon.row("acme.two"))?.processes).toEqual([{ name: "gateway", state: "running", runsIn: "pool" }]);

    const port = daemon.processes.portOf(two);
    daemon.processes.stop(two);
    await waitFor(async () => expect(await readFile(join(history, "logs", "services", `${two}.log`), "utf8")).toContain("let go"), SETTLES);
    expect(daemon.processes.statusOf(two)).toBeUndefined();
    await waitFor(async () => expect(await fetch(`http://127.0.0.1:${String(port)}/`).then(() => "answers", () => "gone")).toBe("gone"), SETTLES);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a process whose module turns out to load native code runs by its command instead", async () => {
    const native = `import { createServer } from "node:http";
if (!import.meta.main) { process.dlopen({ exports: {} }, "/nowhere/voice.node"); }
export const startProcess = async () => {};
if (import.meta.main) { createServer((_, response) => response.end(String(process.pid))).listen(Number(process.env.PORT), "127.0.0.1"); }
`;
    const baked = bakedExtensions({ voice: gatewayManifest });
    await writeFile(join(baked, "voice", "gateway.mjs"), native);
    const daemon = await daemonOf(baked, historyRoot());
    const key = extensionProcessKey("acme.voice", "gateway");
    // Answered by a process of its own, which only its command starts: the module answers nothing.
    await waitFor(async () => expect(await said(daemon, key, "/")).toMatch(/^\d+$/), SETTLES);
    expect(daemon.processes.statusOf(key)).not.toHaveProperty("hosted");
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a host that cannot start is given up on, said once, and today's host and the commands run everything", async () => {
    const baked = bakedExtensions({ good: { server: "server.mjs", ...gatewayManifest } });
    writeExtension(join(baked, "good"), { name: "good", server: "server.mjs", ...gatewayManifest }, { "server.mjs": serving({}), "gateway.mjs": GATEWAY });
    const daemon = await daemonOf(baked, historyRoot(), { command: { file: "node", args: ["-e", "process.exit(1)"] } });
    await waitFor(async () => expect(await daemon.get("acme.good/ping")).toBe("pong"), SETTLES);
    expect((await daemon.row("acme.good"))?.backend).toEqual({ state: "running" });
    const key = extensionProcessKey("acme.good", "gateway");
    await waitFor(async () => expect(await said(daemon, key, "/")).toMatch(/^\d+$/), SETTLES);
    expect(daemon.processes.statusOf(key)?.hosted).toBeUndefined();
    expect(daemon.warned.filter((line) => line.includes("extension-threads"))).toHaveLength(1);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a host that dies is started again with everything it ran", async () => {
    const baked = bakedExtensions({ good: { server: "server.mjs" } });
    await writeFile(join(baked, "good", "server.mjs"), serving({ pid: "return process.pid" }));
    const daemon = await daemonOf(baked, historyRoot());
    const pid = Number(await daemon.get("acme.good/pid"));
    process.kill(pid, "SIGKILL");
    await waitFor(async () => expect(Number(await daemon.get("acme.good/pid"))).toBeGreaterThan(0), SETTLES);
    expect(await daemon.get("acme.good/pid")).not.toBe(String(pid));
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("without a host of its own to hand, a daemon run by bun uses today's from the start", async () => {
    const baked = bakedExtensions({ good: { server: "server.mjs" } });
    await mkdir(join(baked, "good"), { recursive: true });
    await writeFile(join(baked, "good", "server.mjs"), serving({}));
    const daemon = await daemonOf(baked, historyRoot(), {});
    expect((await daemon.row("acme.good"))?.backend).toEqual({ state: "running" });
    expect(daemon.warned.filter((line) => line.includes("extension-threads"))).toHaveLength(1);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load
