import type { ChildProcess } from "node:child_process";
import { processIdentity, sameProcess } from "@intentic/base/proc-stat";
import { listenerRows } from "../ports/port-scan.js";
import { spawnAs } from "../workload/workload-class.js";
import { closeSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { pidsOf } from "../seams/session-processes.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Backoff, createBackoff } from "@intentic/base/async";
import { portCandidate, servesChild } from "../ports/port-candidate.js";
import type { Logger } from "pino";
import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { SERVICE_SESSION_PREFIX } from "../terminal/terminal-session.js";
import { childEnv } from "../workload/child-env.js";
import { killGroup } from "../workload/process-group.js";

// Daemon-supervised background services (messaging gateways, `contributes.processes` extensions), not terminal panels:
// exits are events, and a crash respawns on the shared backoff ladder. (2026-12-31) One whose program is a module as well
// runs on a thread of the extension host when that is attached (`hostOn`), and here by its command when it is not. dockerd and local model servers stay out, since
// they must survive a daemon restart and a child cannot outlive its parent.

export const serviceSession = (key: string): string => `${SERVICE_SESSION_PREFIX}${key}`;

// Stamped into every child's env so a later boot can find one orphaned by an unclean daemon death.
const SERVICE_ENV = "INTENTIC_SERVICE";

interface ServiceSpec {
    // Runs via `sh -c` in `cwd` with PORT (stable across respawns) and `env`; PATH gets node_modules/.bin.
    readonly command: string;
    readonly cwd: string;
    readonly env?: Record<string, string>;
    // (2026-12-31) The same program as a module the extension host can run on a thread, which it does while a ProcessHost is
    // attached and able. `command` stays what runs everywhere else.
    readonly hosted?: HostedModule | undefined;
}

export interface HostedModule {
    // The extension it belongs to, and whether that one's code came from outside the image.
    readonly extension: string;
    readonly outside: boolean;
    // Relative to the service's `cwd`.
    readonly module: string;
}

// One service as the extension host runs it: the program, the environment its process would have had, and where its
// output goes.
export interface HostedService extends HostedModule {
    readonly key: string;
    readonly dir: string;
    readonly env: Readonly<Record<string, string>>;
    readonly log: string;
    // Moves with every start(), so a service stopped and started again starts over.
    readonly run: number;
}

export interface Placed {
    readonly at: number;
    readonly why: string;
}

export interface HostedServiceStatus {
    readonly state: "starting" | "running" | "error";
    readonly detail?: string | undefined;
    // `process`: its code may not run on a thread, so its command is run here instead.
    readonly runsIn: "pool" | "thread" | "process";
    readonly movedOut?: Placed | undefined;
    readonly off?: Placed | undefined;
    readonly restarts: number;
    readonly since: number;
}

// The extension host's threads as this supervisor needs them (extensions/backend/threads/threads-supervisor.ts).
export interface ProcessHost {
    // The whole set it should run now.
    readonly run: (services: readonly HostedService[]) => void;
    readonly statusOf: (key: string) => HostedServiceStatus | undefined;
    readonly onChange: (listener: () => void) => () => void;
    // False once it could not start: everything it was given runs by its command from then on.
    readonly able: () => boolean;
}

export interface ServiceStatus {
    readonly key: string;
    readonly leader?: number;
    // No terminal 'failed' state on purpose: a wanted service keeps retrying; restarts and the log show trouble.
    readonly state: "running" | "backoff";
    readonly port: number;
    // Uninvited respawns since start(); resets only on a fresh start(), so flapping accumulates, not blinks.
    readonly restarts: number;
    // Epoch ms of the last state change, the terminals row's activity clock.
    readonly since: number;
    readonly lastExitCode?: number;
    // Where it was started, so a caller whose idea of that moved (an extension now run from its source checkout) can
    // tell a process to move from one already in place; start() leaves a running key alone.
    readonly cwd: string;
    // How the extension host has it, for one that runs there instead of as a process of its own.
    readonly hosted?: HostedServiceStatus;
}

export interface ServiceProcesses {
    // Runs what can run on the extension host's threads there from now on; called once, before anything starts.
    readonly hostOn: (host: ProcessHost) => void;
    // Assigns a port and supervises until stop(); no-op if already tracked, even mid-backoff.
    readonly start: (key: string, spec: ServiceSpec) => Promise<void>;
    // Untracks, then SIGTERMs the process group, SIGKILL after a grace a wedged SDK can't veto.
    readonly stop: (key: string) => void;
    readonly running: (key: string) => boolean;
    readonly listeningPortOf: (key: string) => Promise<number | undefined>;
    readonly portOf: (key: string) => number | undefined;
    readonly statusOf: (key: string) => ServiceStatus | undefined;
    readonly list: () => ServiceStatus[];
    // Where this service's output is, for the terminal route's `tail -F` view; defined while tracked.
    readonly logPathOf: (key: string) => string | undefined;
    // SIGTERMs every child; killOrphanServiceProcesses at next boot backstops one that ignored it.
    readonly stopAll: () => void;
}

interface ServiceTiming {
    readonly backoffStartMs: number;
    readonly backoffCapMs: number;
    // A child that stayed up at least this long ran; its next crash starts the backoff ladder over.
    readonly stableMs: number;
    readonly termGraceMs: number;
}

const DEFAULT_TIMING: ServiceTiming = { backoffStartMs: 1_000, backoffCapMs: 60_000, stableMs: 60_000, termGraceMs: 3_000 };

// One rotation, size-capped, so a chatty gateway can't fill /history; one prior generation is enough.
const LOG_ROTATE_BYTES = 4 * 1_048_576;

interface Entry {
    readonly spec: ServiceSpec;
    // Whether the extension host runs it, rather than a child of this process.
    hosted: boolean;
    readonly run: number;
    port: number;
    child: ChildProcess | undefined;
    state: "running" | "backoff";
    restarts: number;
    since: number;
    lastExitCode: number | undefined;
    spawnedAt: number;
    readonly ladder: Backoff;
    retry: NodeJS.Timeout | undefined;
}

export const createServiceProcesses = (logsDir: string, logger: Logger, timing: ServiceTiming = DEFAULT_TIMING): ServiceProcesses => {
    const current = new Map<string, Entry>();
    let host: ProcessHost | undefined;
    let runs = 0;

    const logPath = (key: string): string => join(logsDir, `${key}.log`);

    // Append fd for stdout+stderr, rotated past the cap. An fd, not a stream, so the kernel does the writing and a slow
    // disk backpressures the child, not the daemon.
    const openLog = (key: string): number => {
        // allow(daemon-sync-io): once per start of a service, never per request, and its child is there when the call that started it returns, which `leader` is read on
        mkdirSync(logsDir, { recursive: true });
        const path = logPath(key);
        try {
            // allow(daemon-sync-io): as above
            if (statSync(path).size > LOG_ROTATE_BYTES) {
                // allow(daemon-sync-io): as above
                renameSync(path, `${path}.1`);
            }
        } catch {
            // no log yet
        }
        // allow(daemon-sync-io): as above
        return openSync(path, "a");
    };

    const tellHost = (): void => {
        host?.run(
            [...current].flatMap(([key, { hosted, spec, port, run }]) =>
                hosted && spec.hosted !== undefined
                    ? [{ ...spec.hosted, key, dir: spec.cwd, env: { ...spec.env, PORT: String(port) }, log: logPath(key), run }]
                    : [],
            ),
        );
    };

    // The hosted services as they were last said, to say again only what moved.
    let said = "";
    const followHost = (attached: ProcessHost): void => {
        const leaving = [...current].filter(([key, entry]) => entry.hosted && (!attached.able() || attached.statusOf(key)?.runsIn === "process"));
        for (const [key, entry] of leaving) {
            entry.hosted = false;
            logger.info({ service: key }, "service runs as a process of its own: the extension host cannot run it on a thread");
            spawnChild(key, entry);
        }
        if (leaving.length > 0) {
            tellHost();
        }
        for (const [key, entry] of current) {
            const status = entry.hosted ? attached.statusOf(key) : undefined;
            if (status?.state === "error" && status.off === undefined && status.detail?.includes("EADDRINUSE") === true) {
                void movePort(key, entry);
            }
        }
        const now = JSON.stringify([...current].map(([key, entry]) => [key, entry.hosted ? attached.statusOf(key) : null]));
        if (now !== said) {
            said = now;
            publishRuntimeChange("panels", "terminals");
        }
    };

    const movePort = async (key: string, entry: Entry): Promise<void> => {
        const taken = entry.port;
        const port = await portCandidate();
        if (current.get(key) === entry && entry.hosted && entry.port === taken) {
            entry.port = port;
            tellHost();
        }
    };

    // Keep a service's port across ordinary crashes. A different listener taking it
    // during backoff must not keep the service in a permanent bind-failure loop.
    const restart = async (key: string, entry: Entry) => {
        try {
            if ((await listenerRows()).some((row) => row.port === entry.port && row.forwardable)) {
                entry.port = await portCandidate();
            }
        } catch (error) {
            logger.warn({ err: error, service: key }, "Could not check the service port before restart");
        }
        if (current.get(key) === entry) {
            spawnChild(key, entry);
            publishRuntimeChange("panels", "terminals");
        }
    };

    const spawnChild = (key: string, entry: Entry): void => {
        const fd = openLog(key);
        const binDir = join(entry.spec.cwd, "node_modules", ".bin");
        const child = spawnAs({ class: "service" }, "sh", ["-c", entry.spec.command], {
            cwd: entry.spec.cwd,
            env: {
                ...childEnv({ ...process.env, UV_THREADPOOL_SIZE: "4", GOMAXPROCS: "4" }),
                ...entry.spec.env,
                PATH: `${binDir}:${process.env["PATH"] ?? ""}`,
                PORT: String(entry.port),
                [SERVICE_ENV]: key,
            },
            // Own process group, killable as a unit; found after a crash by its env stamp, not by parentage.
            detached: true,
            stdio: ["ignore", fd, fd],
        });
        // allow(daemon-sync-io): lets go of this process's copy of a descriptor it wrote nothing to
        closeSync(fd);
        entry.child = child;
        entry.state = "running";
        entry.since = Date.now();
        entry.spawnedAt = entry.since;
        const exited = (code: number | null, signal: NodeJS.Signals | null): void => {
            // stop() untracked it, a fresh start() replaced it, or this child's end was already handled: nothing to respawn.
            if (current.get(key) !== entry || entry.child !== child) {
                return;
            }
            entry.child = undefined;
            entry.lastExitCode = code ?? undefined;
            entry.state = "backoff";
            entry.since = Date.now();
            entry.restarts += 1;
            // A run that lasted resets the ladder, rather than inheriting a cap grown during an earlier bad stretch.
            const retryInMs = entry.ladder.next(Date.now() - entry.spawnedAt);
            logger.warn({ service: key, code, signal, restarts: entry.restarts, retryInMs }, "service process exited, respawning after backoff");
            publishRuntimeChange("panels", "terminals");
            entry.retry = setTimeout(() => {
                entry.retry = undefined;
                void restart(key, entry);
            }, retryInMs);
        };
        child.on("error", (error) => {
            logger.error({ err: error, service: key }, "service process failed to spawn");
            // A child that never started (a missing cwd, EAGAIN) emits no 'exit': its backoff starts here or never.
            if (child.pid === undefined) {
                exited(null, null);
            }
        });
        child.on("exit", exited);
    };

    return {
        hostOn: (attached) => {
            host = attached;
            attached.onChange(() => followHost(attached));
        },
        start: async (key, spec) => {
            if (current.has(key)) {
                return;
            }
            const port = await portCandidate();
            // A concurrent start of the same key won the race during the port await; leave it be.
            if (current.has(key)) {
                return;
            }
            runs += 1;
            const entry: Entry = {
                spec,
                hosted: spec.hosted !== undefined && host?.able() === true,
                run: runs,
                port,
                child: undefined,
                state: "running",
                restarts: 0,
                since: Date.now(),
                lastExitCode: undefined,
                spawnedAt: Date.now(),
                ladder: createBackoff({ floorMs: timing.backoffStartMs, capMs: timing.backoffCapMs, stableMs: timing.stableMs }),
                retry: undefined,
            };
            current.set(key, entry);
            if (entry.hosted) {
                tellHost();
            } else {
                spawnChild(key, entry);
            }
            publishRuntimeChange("panels", "terminals");
        },
        stop: (key) => {
            const entry = current.get(key);
            if (entry === undefined) {
                return;
            }
            current.delete(key); // first, so the exit handler sees an untracked entry and stays quiet
            clearTimeout(entry.retry);
            if (entry.child !== undefined) {
                killGroup(entry.child, timing.termGraceMs);
            }
            if (entry.hosted) {
                tellHost();
            }
            publishRuntimeChange("panels", "terminals");
        },
        running: (key) => {
            const entry = current.get(key);
            return entry !== undefined && status(key, entry, host).state === "running";
        },
        portOf: (key) => current.get(key)?.port,
        listeningPortOf: async (key) => {
            const entry = current.get(key);
            if (entry?.hosted === true) {
                // Running there, it already said it listens.
                return host?.statusOf(key)?.state === "running" ? entry.port : undefined;
            }
            const child = entry?.child;
            if (!entry || child?.pid === undefined || !(await servesChild(entry.port, child.pid))) {
                return undefined;
            }
            return current.get(key) === entry && entry.child === child ? entry.port : undefined;
        },
        statusOf: (key) => {
            const entry = current.get(key);
            return entry === undefined ? undefined : status(key, entry, host);
        },
        list: () => [...current.entries()].map(([key, entry]) => status(key, entry, host)),
        logPathOf: (key) => (current.has(key) ? logPath(key) : undefined),
        stopAll: () => {
            for (const entry of current.values()) {
                clearTimeout(entry.retry);
                if (entry.child !== undefined) {
                    killGroup(entry.child, timing.termGraceMs);
                }
            }
            const stopped = current.size > 0;
            current.clear();
            tellHost();
            if (stopped) {
                publishRuntimeChange("panels", "terminals");
            }
        },
    };
};

const status = (key: string, entry: Entry, host: ProcessHost | undefined): ServiceStatus => {
    const hosted = entry.hosted ? host?.statusOf(key) : undefined;
    return {
        key,
        // One the host has not placed yet starts as a child does: running until it says otherwise.
        state: hosted === undefined ? entry.state : hosted.state === "error" ? "backoff" : "running",
        ...opt("leader", entry.child?.pid),
        port: entry.port,
        restarts: entry.restarts + (hosted?.restarts ?? 0),
        since: hosted?.since ?? entry.since,
        ...opt("lastExitCode", entry.lastExitCode),
        cwd: entry.spec.cwd,
        ...opt("hosted", hosted),
    };
};

// Boot backstop for an unclean daemon death: orphans keep holding ports and connections the new daemon knows nothing
// about. Found via the env stamp in procfs, killed by group; the SIGKILL is unref'd so boot doesn't wait.
export const killOrphanServiceProcesses = async (logger: Logger): Promise<void> => {
    const pids = await pidsOf("/proc");
    await Promise.all(
        pids.map(async (pid) => {
            if (pid === process.pid) {
                return;
            }
            try {
                const identity = processIdentity(pid);
                const environ = await readFile(`/proc/${pid}/environ`, "utf8");
                const stamped = environ.split("\0").find((entry) => entry.startsWith(`${SERVICE_ENV}=`));
                if (stamped === undefined || !identity || !sameProcess(identity)) {
                    return;
                }
                logger.warn({ pid, service: stamped.slice(SERVICE_ENV.length + 1) }, "killing a service process orphaned by a previous daemon");
                const group = -pid; // detached spawn made each service child its own group leader
                process.kill(group, "SIGTERM");
                setTimeout(() => {
                    try {
                        const now = processIdentity(pid);
                        if (!now || now.startTimeTicks === identity.startTimeTicks) {
                            process.kill(group, "SIGKILL");
                        }
                    } catch {
                        // gone within the grace
                    }
                }, DEFAULT_TIMING.termGraceMs).unref();
            } catch {
                // raced away, or not ours to read; not an orphan we can act on
            }
        }),
    );
};
