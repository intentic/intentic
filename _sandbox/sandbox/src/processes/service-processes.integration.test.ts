import { createServer } from "node:net";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Logger } from "pino";
import { createServiceProcesses, type HostedService, type HostedServiceStatus, type ProcessHost, type ServiceProcesses } from "./service-processes.js";

// Runs against real processes: exit detection, group kills, and respawn are exactly what a mocked child proves nothing
// about. Timing is injected small so a crash loop costs milliseconds.

const logger = unstubbed<Logger>("logger", { info: () => {}, warn: () => {}, error: () => {} });

const TIMING = { backoffStartMs: 40, backoffCapMs: 160, stableMs: 10_000, termGraceMs: 300 };

let supervisor: ServiceProcesses | undefined;
afterEach(() => {
    supervisor?.stopAll();
    supervisor = undefined;
});

const logsDir = (): string => mkdtempSync(join(tmpdir(), "svc-logs-"));

// What the service has written, once it reads as `line`.
const logged = (path: string, line: RegExp): Promise<string> =>
    waitFor(async () => {
        const said = line.exec(await readFile(path, "utf8"));
        expect(said).not.toBeNull();
        return said?.[1] ?? "";
    }, SETTLES);

test("a service runs with its assigned PORT in the environment and its output in its log file", async () => {
    const dir = logsDir();
    supervisor = createServiceProcesses(dir, logger, TIMING);
    await supervisor.start("echo-port", { cwd: dir, command: `echo "listening on $PORT"; exec sleep 30` });
    expect(supervisor.running("echo-port")).toBe(true);
    const path = supervisor.logPathOf("echo-port") ?? "";
    expect(path).toBe(join(dir, "echo-port.log"));
    expect(await logged(path, /listening on (\d+)\n/)).toBe(String(supervisor.portOf("echo-port")));
});

test("a crashing service is respawned with the exit code on the record and the port kept stable", async () => {
    const dir = logsDir();
    const service = (supervisor = createServiceProcesses(dir, logger, TIMING));
    await service.start("crasher", { cwd: dir, command: "exit 7" });
    const port = service.portOf("crasher");
    await waitFor(() => expect(service.statusOf("crasher")?.restarts).toBeGreaterThanOrEqual(2), SETTLES);
    expect(service.statusOf("crasher")).toMatchObject({ lastExitCode: 7, port });
});

// A child that never starts emits 'error' and no 'exit'; without the backoff it would read as running forever.
test("a service whose child could not even start is retried on the backoff, never shown as running", async () => {
    const dir = logsDir();
    const failures: unknown[] = [];
    const service = (supervisor = createServiceProcesses(dir, unstubbed<Logger>("logger", { warn: () => {}, error: (payload: unknown) => void failures.push(payload) }), TIMING));
    await service.start("no-cwd", { cwd: join(dir, "removed"), command: "sleep 30" });
    await waitFor(() => expect(service.statusOf("no-cwd")?.restarts).toBeGreaterThanOrEqual(2), SETTLES);
    expect(service.statusOf("no-cwd")?.state).toBe("backoff");
    expect(failures[0]).toEqual({ err: expect.objectContaining({ code: "ENOENT" }), service: "no-cwd" });
});

// Forks a child, like a gateway with a helper: a helper left behind would keep the port and the connection.
test("stop ends the whole process group, the helper it forked included", async () => {
    const dir = logsDir();
    supervisor = createServiceProcesses(dir, logger, TIMING);
    await supervisor.start("looper", { cwd: dir, command: `sleep 30 & echo "helper $!"; wait` });
    const helper = Number(await logged(join(dir, "looper.log"), /helper (\d+)\n/));
    supervisor.stop("looper");
    expect(supervisor.statusOf("looper")).toBeUndefined();
    // Empty for one that ended and waits to be reaped, too.
    await waitFor(async () => expect(await readFile(`/proc/${String(helper)}/cmdline`, "utf8").catch(() => "")).toBe(""), SETTLES);
});

test("a start of a service in its backoff leaves the retry to the supervisor, and a stop calls it off", async () => {
    const dir = logsDir();
    // A retry an hour out, so what stands between the crash and the respawn is still standing when it is looked at.
    const service = (supervisor = createServiceProcesses(dir, logger, { ...TIMING, backoffStartMs: 3_600_000, backoffCapMs: 3_600_000 }));
    await service.start("once", { cwd: dir, command: "exit 1" });
    await waitFor(() => expect(service.statusOf("once")?.state).toBe("backoff"), SETTLES);
    const before = service.statusOf("once");
    await service.start("once", { cwd: dir, command: "exit 1" });
    expect(service.statusOf("once")).toEqual(before);
    service.stop("once");
    expect(service.statusOf("once")).toBeUndefined();
});

test("a service port is usable only while this launch owns the listener", async () => {
    const service = (supervisor = createServiceProcesses(logsDir(), logger, TIMING));
    const cwd = logsDir();
    await service.start("worker", { cwd, command: "exec sleep 30" });
    const other = createServer();
    try {
        await new Promise<void>((resolve) => other.listen(service.portOf("worker"), "127.0.0.1", resolve));
        expect(await service.listeningPortOf("worker")).toBeUndefined();
        await service.start("real", { cwd, command: `node -e 'require("net").createServer().listen(+process.env.PORT,"127.0.0.1")'` });
        await waitFor(async () => expect(await service.listeningPortOf("real")).toBe(service.portOf("real")), SETTLES);
    } finally {
        other.close();
    }
});

// The extension host as this supervisor sees it, answering whatever a test last put in it.
const hostStub = () => {
    const statuses = new Map<string, HostedServiceStatus>();
    const listeners = new Set<() => void>();
    let told: readonly HostedService[] = [];
    let able = true;
    const host: ProcessHost = {
        run: (services) => {
            told = services;
        },
        statusOf: (key) => statuses.get(key),
        onChange: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        able: () => able,
    };
    const says = (key: string, status: Partial<HostedServiceStatus>): void => {
        statuses.set(key, { state: "running", runsIn: "pool", restarts: 0, since: 1, ...status });
        for (const listener of listeners) {
            listener();
        }
    };
    const fails = (): void => {
        able = false;
        for (const listener of listeners) {
            listener();
        }
    };
    return { host, says, fails, told: () => told };
};
const MODULE = { extension: "acme.chat", outside: false, module: "gateway.js" };

test("a service with a module is the extension host's to run, on this supervisor's port and log, and only one without starts a process", async () => {
    const dir = logsDir();
    const service = (supervisor = createServiceProcesses(dir, logger, TIMING));
    const { host, says, told } = hostStub();
    service.hostOn(host);
    await service.start("chat", { cwd: dir, command: "exit 1", env: { TOKEN: "t" }, hosted: MODULE });
    await service.start("plain", { cwd: dir, command: "exec sleep 30" });
    const port = service.portOf("chat");
    expect(told()).toEqual([{ ...MODULE, key: "chat", dir, env: { TOKEN: "t", PORT: String(port) }, log: join(dir, "chat.log"), run: 1 }]);
    expect(await service.listeningPortOf("chat")).toBeUndefined();
    says("chat", { restarts: 2 });
    expect(await service.listeningPortOf("chat")).toBe(port);
    expect(service.statusOf("chat")).toMatchObject({ state: "running", restarts: 2, hosted: { runsIn: "pool" } });
    expect(service.statusOf("chat")?.leader).toBeUndefined();
    expect(service.statusOf("plain")?.leader).toBeNumber();
    says("chat", { state: "error", detail: "it ran out of memory", off: { at: 1, why: "it ran out of memory" } });
    expect(service.statusOf("chat")?.state).toBe("backoff");
    // Stopped and started again is a new run of the same program.
    service.stop("chat");
    expect(told()).toEqual([]);
    await service.start("chat", { cwd: dir, command: "exit 1", hosted: MODULE });
    expect(told()[0]?.run).toBe(3);
});

test("a hosted service whose port was taken is given another, as a respawned process is", async () => {
    const dir = logsDir();
    const service = (supervisor = createServiceProcesses(dir, logger, TIMING));
    const { host, says, told } = hostStub();
    service.hostOn(host);
    await service.start("chat", { cwd: dir, command: "exit 1", hosted: MODULE });
    const taken = service.portOf("chat");
    says("chat", { state: "error", detail: `listen EADDRINUSE: address already in use 127.0.0.1:${String(taken)}` });
    await waitFor(() => expect(told()[0]?.env["PORT"]).not.toBe(String(taken)), SETTLES);
    expect(service.portOf("chat")).toBe(Number(told()[0]?.env["PORT"]));
});

test("what the extension host cannot run on a thread, or at all, runs by its command here", async () => {
    const dir = logsDir();
    const service = (supervisor = createServiceProcesses(dir, logger, TIMING));
    const { host, says, fails, told } = hostStub();
    service.hostOn(host);
    for (const key of ["voice", "chat"]) {
        await service.start(key, { cwd: dir, command: "exec sleep 30", hosted: MODULE });
    }
    says("voice", { state: "starting", runsIn: "process" });
    expect(service.statusOf("voice")?.leader).toBeNumber();
    expect(told().map(({ key }) => key)).toEqual(["chat"]);
    fails();
    expect(service.statusOf("chat")?.leader).toBeNumber();
    expect(told()).toEqual([]);
    await service.start("late", { cwd: dir, command: "exec sleep 30", hosted: MODULE });
    expect(service.statusOf("late")?.leader).toBeNumber();
});
