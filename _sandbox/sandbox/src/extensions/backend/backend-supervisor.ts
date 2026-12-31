import type { ChildProcess } from "node:child_process";
import { killGroup } from "../../workload/process-group.js";
import { childEnv } from "../../workload/child-env.js";
import { detachedStamp } from "../../seams/workload-stamp.js";
import { spawnAs } from "../../workload/workload-class.js";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createBackoff, Delayer, Latest } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { extensionApiVersion } from "@intentic/extension-api/protocol";
import type { Logger } from "pino";
import { invalidateContributions } from "../../capabilities/contributions.js";
import type { ExtensionGrant } from "../../auth/grants.js";
import type { ExtensionHost, InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { ProcessHost } from "../../processes/service-processes.js";
import { forwardHostOutput, healthOnceListening } from "./backend-proxy.js";
import { type BackendRoster, type CollectedBackends, createBackendRoster, hostKeyOf, sweepWhileWatched } from "./backend-roster.js";
import {
    activationKeyOf,
    BACKEND_CONFIG_ENV,
    BACKEND_HOST_HEADER,
    type BackendExtensionStatus,
    type BackendHealth,
    type BackendDeviceConfig,
    type BackendHostExtension,
    type BackendReload,
} from "./backend-host-config.js";

// Daemon-side supervisor for the backend host process; extension code runs there, never in the daemon, since loaded
// code cannot be unloaded.
// Only a change to what the host runs touches it: the set of backends, their code, and what each is handed at
// activation (hostKeyOf). When every extension that change would replace or remove handed back a `deactivate`, the
// running host lets those go and loads them again in place (POST /reload) and every other backend keeps running;
// otherwise the host restarts. Everything else a converge learns (which tokens resolve, which /x paths are MCP endpoints,
// which extension is absent or incompatible) is read at request time and lands without either. A restart leaves /x
// answering 503 and holds the MCP door's requests meanwhile (extension-mcp.ts); the daemon spawns, waits for health,
// forwards logs, and respawns with backoff. While an editor is connected, a sweep asks every running backend how it is
// (its own `health`) on a timer, so a backend that stopped serving says so on its row.
// One host for every extension, not one each: a node process costs tens of megabytes resident before any extension
// code loads, paid on every sandbox for every extension with a backend, most of which idle.
// Owns the HOST token (proves a request came through the daemon's gate) and the per-extension tokens, one per enabled
// extension, which its backend and its processes both carry and the extension grant verifies (auth/grants.ts).

// One extension's backend row: the host's own /health states, plus two the supervisor alone can know (absent,
// incompatible).
export type BackendStatus = BackendExtensionStatus | { readonly id: string; readonly state: "absent" | "incompatible"; readonly detail: string };

export interface ExtensionBackendState {
    // `stopped`: no backend to run, or stop() was called. `starting`/`running`/`error`: the host's own arc.
    readonly state: "stopped" | "starting" | "running" | "error";
    readonly detail?: string;
    readonly extensions: readonly BackendStatus[];
}

export interface ExtensionBackend {
    // Converges immediately: enumerates enabled backends and respawns the host. Boot calls this once; everything else
    // uses restart().
    start(): Promise<void>;
    // Debounced converge; safe to call in bursts (toggle, install, workspace-extension edit). Restarts the host only when
    // what it would run changed.
    restart(): void;
    // (2026-12-24) A new host over the same extensions, whatever changed: a machine resumed from suspend carries backends
    // that were told it was about to sleep and whose connections are dead, and each starts over as after a boot.
    respawn(): Promise<void>;
    stop(): void;
    status(): ExtensionBackendState;
    // Calls `listener` after every move of `status()`; answers the unsubscribe. What a request held across a restart
    // waits on (extension-mcp.ts heldTarget).
    onStateChange(listener: () => void): () => void;
    statusOf(id: string): BackendStatus | undefined;
    // Where the /x proxy forwards while the host is up; undefined means answer 503 with the current state's detail.
    proxyTarget(): { readonly port: number; readonly hostToken: string } | undefined;
    // Whether an /x path lands in an MCP endpoint an extension's backend answers itself (toolServersOf), as of the last
    // converge: only the daemon's MCP door, which checks the turn's lease, may forward there, so /x/* refuses it.
    isToolPath(pathname: string): boolean;
    // Extension grant resolver (auth/grants.ts): maps a minted per-extension token to the extension and its declared
    // daemon reach, as of the last converge or grantFor.
    verifyExtensionToken(presented: string): ExtensionGrant | undefined;
    // The token an extension's process is started with: minted (once per daemon lifetime) and made to resolve now,
    // so a process that dials the daemon before the next converge is not refused. A disabled or removed extension's
    // stops resolving at the converge its toggle or removal triggers.
    grantFor(extension: InstalledExtension): string;
    // (2026-12-31) The owner's yes to what the rebuilt host switched off for failing on its own: the extension's backend and
    // the processes of these service keys. False when none of them was off, which on today's host is always.
    startAgain(id: string, processes: readonly string[]): Promise<boolean>;
    // Runs extensions' declared processes on threads beside the backends; absent where each is a process of its own.
    readonly processes?: ProcessHost | undefined;
}

// Resolves the host entry beside this file so dev and dist take the same code path (.js under node, .ts under bun).
// Uses an absolute path so the spawn's cwd cannot change which one runs.
const hostCommand = (): { readonly file: string; readonly args: readonly string[] } => {
    const dev = import.meta.url.endsWith(".ts");
    const entry = fileURLToPath(new URL(dev ? "./backend-host-main.ts" : "./backend-host-main.js", import.meta.url));
    return { file: process.execPath, args: dev ? ["--conditions=@intentic/src", entry] : [entry] };
};

const HEALTH_TIMEOUT_MS = 15_000;
// What a host's key reads once a reload it was sent went unanswered or refused: no set of backends hashes to it, so the
// next converge never takes that host for one already running what it wants.
const UNKNOWN_HOST_KEY = "unknown";
const RESTART_DEBOUNCE_MS = 300;
const BACKOFF_START_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;

interface SpawnedHost {
    readonly child: ChildProcess;
    port: number;
    readonly hostToken: string;
    readonly workspaceRoot: string;
    // What it runs now (hostKeyOf, and the backends behind it): an unchanged key means a converge leaves it running. Moved
    // by an in-place reload, which keeps the same process, so the object stays the one its exit handler compares.
    key: string;
    runnable: readonly BackendHostExtension[];
}

export interface ExtensionBackendOptions {
    // How long a spawned host has to answer /health before it is killed and retried; a test shortens it.
    readonly healthTimeoutMs?: number;
    // The one the rebuilt host used, when this one takes over from it (threads/threads-supervisor.ts).
    readonly roster?: BackendRoster;
}

export const createExtensionBackend = (
    services: () => ExtensionHost,
    daemonPort: number,
    logger: Logger,
    { healthTimeoutMs = HEALTH_TIMEOUT_MS, roster = createBackendRoster(services, logger) }: ExtensionBackendOptions = {},
): ExtensionBackend => {
    let desired = false;
    let host: SpawnedHost | undefined;
    let state: ExtensionBackendState = { state: "stopped", extensions: [] };
    const stateListeners = new Set<() => void>();
    const setState = (next: ExtensionBackendState): void => {
        state = next;
        // oxlint-disable-next-line unicorn/no-useless-spread -- The spread snapshots the listeners, each of which may remove itself.
        for (const listener of [...stateListeners]) {
            listener();
        }
    };
    // Climbs while the host keeps dying on arrival; resets the moment one answers /health.
    const ladder = createBackoff({ floorMs: BACKOFF_START_MS, capMs: BACKOFF_CAP_MS });
    // The converge in flight. A newer one, or stop(), aborts it: it then spawns no host that nothing would own, and stops
    // waiting on /health for one it no longer wants, rather than carrying on to be ignored.
    const converging = new Latest();
    const debounce = new Delayer<void>(RESTART_DEBOUNCE_MS);
    // The wait before trying again after a host died or never answered. A timer and not a Delayer, since its length is
    // the ladder's; one slot, cleared before it is set, so a second schedule replaces the first instead of leaving it to
    // fire after stop() cleared only the second.
    let retry: NodeJS.Timeout | undefined;
    const retryLater = (): void => {
        clearTimeout(retry);
        retry = setTimeout(() => void converge(), ladder.next());
    };

    // The host's whole process group, SIGKILL after a grace, as the service supervisor ends its children: a SIGTERM to
    // the host alone left anything a backend started running, and a host wedged in an extension's code kept its port
    // and memory beside the one respawned in its place.
    const kill = (): void => {
        if (host !== undefined) {
            killGroup(host.child);
            host = undefined;
        }
    };

    // The host's own rows from its last /health, kept so a converge that leaves it running can still report them.
    let hostStatuses: readonly BackendExtensionStatus[] = [];
    // The rows only the supervisor knows (absent, incompatible), as of the last converge, for a sweep to report beside.
    let lastReported: readonly BackendStatus[] = [];

    // Whether the running host can take `next` in place: the same workspace, and every backend it runs that would change
    // or go handed back a `deactivate` (its status says `reloadable`). A backend arriving needs nothing of the host.
    const reloadableTo = (spawned: SpawnedHost, workspaceRoot: string, next: readonly BackendHostExtension[]): boolean => {
        if (spawned.workspaceRoot !== workspaceRoot) {
            return false;
        }
        const wanted = new Map(next.map((extension) => [extension.id, activationKeyOf(extension)]));
        return spawned.runnable.every(
            (extension) =>
                wanted.get(extension.id) === activationKeyOf(extension) || hostStatuses.find((status) => status.id === extension.id)?.reloadable === true,
        );
    };

    // The host's answer to an in-place reload, or undefined for a refusal or no answer, which the caller meets with a
    // restart.
    const reloadInPlace = async (spawned: SpawnedHost, next: readonly BackendHostExtension[]): Promise<readonly BackendExtensionStatus[] | undefined> => {
        try {
            const response = await fetch(`http://127.0.0.1:${spawned.port}/reload`, {
                method: "POST",
                headers: { [BACKEND_HOST_HEADER]: spawned.hostToken, "content-type": "application/json" },
                body: JSON.stringify({ extensions: next } satisfies BackendReload),
                signal: AbortSignal.timeout(healthTimeoutMs),
            });
            if (!response.ok) {
                logger.info({ status: response.status, detail: await response.text() }, "extension backends could not reload in place: restarting the host");
                return undefined;
            }
            // SAFETY: the host is this build's own child (backend-host.ts), which answers a reload with its BackendHealth.
            return ((await response.json()) as BackendHealth).extensions;
        } catch (error) {
            logger.warn({ err: error }, "extension backend host did not answer its reload: restarting it");
            return undefined;
        }
    };

    // Asks the running host how every backend is (`?deep` runs each one's own health check) and folds the answer into the
    // rows. A sweep that finds the host gone or replaced says nothing: the exit handler or the next converge does.
    const sweepHealth = async (): Promise<void> => {
        const spawned = host;
        if (spawned === undefined || state.state !== "running") {
            return;
        }
        const at = converging.current;
        try {
            const response = await fetch(`http://127.0.0.1:${spawned.port}/health?deep=1`, {
                headers: { [BACKEND_HOST_HEADER]: spawned.hostToken },
                signal: AbortSignal.timeout(healthTimeoutMs),
            });
            if (!response.ok) {
                return;
            }
            // SAFETY: the host is this build's own child (backend-host.ts), which answers /health with its BackendHealth.
            const health = (await response.json()) as BackendHealth;
            if (host !== spawned || at !== converging.current || state.state !== "running") {
                return;
            }
            hostStatuses = health.extensions;
            setState({ state: "running", extensions: [...health.extensions, ...lastReported] });
        } catch (error) {
            logger.info({ err: error }, "extension backend health sweep got no answer; the exit handler or the next sweep says more");
        }
    };
    let stopSweep = (): void => undefined;
    // The in-place reload in flight, if any, settling once what the host runs is recorded.
    let reloadLanding: Promise<unknown> | undefined;

    // The in-place half of a converge: `done` when the running host took the new set, `superseded` when a later converge
    // started meanwhile, `restart` when it could not or would not, which the caller answers by replacing the host.
    const replaceInPlace = async (
        signal: AbortSignal,
        key: string,
        workspaceRoot: string,
        collected: { readonly runnable: readonly BackendHostExtension[]; readonly reported: readonly BackendStatus[] },
    ): Promise<"done" | "superseded" | "restart"> => {
        const spawned = host;
        if (spawned === undefined || state.state !== "running" || collected.runnable.length === 0 || !reloadableTo(spawned, workspaceRoot, collected.runnable)) {
            return "restart";
        }
        // What the host runs is recorded as the reload lands, whether or not this converge is still wanted by then: the
        // host applies a reload it was sent either way, and the converge that superseded this one waits for this landing
        // before it compares against the host.
        const landing = (async (): Promise<readonly BackendExtensionStatus[] | undefined> => {
            const statuses = await reloadInPlace(spawned, collected.runnable);
            if (host === spawned) {
                if (statuses === undefined) {
                    // Refused or unanswered, the host runs something nobody can name: no converge may read it as
                    // already running what it wants.
                    spawned.key = UNKNOWN_HOST_KEY;
                } else {
                    spawned.key = key;
                    spawned.runnable = collected.runnable;
                    hostStatuses = statuses;
                }
            }
            return statuses;
        })();
        reloadLanding = landing;
        const statuses = await landing.finally(() => {
            if (reloadLanding === landing) {
                reloadLanding = undefined;
            }
        });
        if (signal.aborted) {
            return "superseded";
        }
        if (statuses === undefined || host !== spawned) {
            return "restart";
        }
        setState({ state: "running", extensions: [...statuses, ...collected.reported] });
        void sweepHealth();
        return "done";
    };

    const converge = async (): Promise<void> => {
        const signal = converging.next();
        clearTimeout(retry);
        let collected: CollectedBackends;
        try {
            collected = await roster.collect();
        } catch (error) {
            // Nothing learnt, so nothing to change: a host already running keeps running on what it was given. Nor does
            // a converge already superseded or stopped report it, over whatever state came after it.
            if (host === undefined && !signal.aborted) {
                setState({ state: "error", detail: errorMessage(error), extensions: [] });
            }
            return;
        }
        // A reload a superseded converge already sent lands on the host whatever happens to that converge: waited for,
        // so the host is compared as it will be rather than as it was.
        const pending = reloadLanding;
        if (pending !== undefined && !signal.aborted) {
            await pending;
        }
        if (signal.aborted) {
            return;
        }
        // Read at request time, so these land whether or not the host restarts.
        roster.adopt(collected);
        lastReported = collected.reported;
        const workspaceRoot = services().workspace.root;
        const key = hostKeyOf(workspaceRoot, collected.runnable);
        // The same backends, the same code, the same activation: the running host is already what this converge wants.
        if (host !== undefined && host.key === key && state.state === "running") {
            setState({ state: "running", extensions: [...hostStatuses, ...collected.reported] });
            return;
        }
        // Only backends that can be let go of change: the running host replaces them and keeps the rest running.
        const inPlace = await replaceInPlace(signal, key, workspaceRoot, collected);
        if (inPlace !== "restart") {
            return;
        }
        kill();
        if (collected.runnable.length === 0) {
            hostStatuses = [];
            setState({ state: "stopped", extensions: collected.reported });
            return;
        }
        setState({ state: "starting", extensions: collected.reported });
        // Asked again after the last wait before the spawn: a host started for a converge stopped or superseded meanwhile
        // would belong to nobody, left running after stop() or beside the next converge's own.
        if (signal.aborted) {
            return;
        }
        const hostToken = randomBytes(32).toString("hex");
        const config: BackendDeviceConfig = {
            port: 0,
            hostToken,
            daemonUrl: `http://127.0.0.1:${daemonPort}`,
            workspaceRoot,
            apiVersion: extensionApiVersion,
            extensions: collected.runnable,
        };
        const command = hostCommand();
        const child = spawnAs({ class: "service" }, command.file, command.args, {
            // Stamped, since its own group is out of reach of netd's group kill: the boot sweep ends one an
            // earlier daemon run left behind. Bounded thread pools via childEnv so the daemon's UV_THREADPOOL_SIZE=32
            // does not leak 32 idle libuv worker threads into the extension host.
            env: { ...childEnv({ ...process.env, UV_THREADPOOL_SIZE: "4", GOMAXPROCS: "4" }), ...detachedStamp("backend-host"), [BACKEND_CONFIG_ENV]: JSON.stringify(config) },
            // A process group of its own, killable as a unit with whatever its backends started.
            detached: true,
            stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
        forwardHostOutput(child, logger);
        const spawned: SpawnedHost = { child, port: 0, hostToken, workspaceRoot, key, runnable: collected.runnable };
        host = spawned;
        // Judged by which host this is, not by the converge that started it: a later converge that left it running
        // still wants its death noticed.
        child.on("error", (error) => {
            if (host === spawned) {
                setState({ state: "error", detail: error.message, extensions: collected.reported });
            }
        });
        child.on("exit", (code, exitSignal) => {
            if (host !== spawned || !desired) {
                return;
            }
            // Uninvited death: report it and respawn with backoff rather than leave /x dead forever.
            setState({ state: "error", detail: `the backend host exited (${exitSignal ?? code})`, extensions: collected.reported });
            host = undefined;
            retryLater();
        });
        const health = await healthOnceListening(spawned, signal, healthTimeoutMs);
        if (signal.aborted) {
            return;
        }
        if (health === undefined) {
            // A host that died on arrival was already reported and rescheduled by its exit handler, which said how it
            // ended; that sentence stands.
            if (host !== spawned) {
                return;
            }
            // Alive but silent, most likely an activation that never returns: every backend waits behind it, so it is
            // killed and tried again on the same ladder as a death, rather than left holding /x at 503 until something
            // else restarts it.
            logger.warn({ timeoutMs: healthTimeoutMs }, "extension backend host did not answer /health in time: killing it and retrying");
            kill();
            setState({
                state: "error",
                detail: `the backend host did not become healthy within ${healthTimeoutMs / 1_000}s`,
                extensions: collected.reported,
            });
            retryLater();
            return;
        }
        ladder.reset();
        hostStatuses = health.extensions;
        setState({ state: "running", extensions: [...health.extensions, ...collected.reported] });
        void sweepHealth();
    };

    return {
        start: async () => {
            desired = true;
            stopSweep();
            stopSweep = sweepWhileWatched(sweepHealth);
            await converge();
        },
        restart: () => {
            // Every caller is saying the extension set may have moved (an install, a toggle, a removal, an approval, a
            // write under an extension's folder), which is what the contribution inventory is built from. Whether the
            // host itself restarts is the converge's to decide, by what it would run.
            invalidateContributions();
            if (!desired) {
                return;
            }
            void debounce.trigger(converge);
        },
        respawn: async () => {
            if (!desired) {
                return;
            }
            kill();
            setState({ state: "starting", extensions: lastReported });
            await converge();
        },
        stop: () => {
            desired = false;
            converging.abort();
            debounce.cancel();
            clearTimeout(retry);
            stopSweep();
            kill();
            setState({ state: "stopped", extensions: [] });
        },
        status: () => state,
        onStateChange: (listener) => {
            stateListeners.add(listener);
            return () => void stateListeners.delete(listener);
        },
        statusOf: (id) => state.extensions.find((extension) => extension.id === id),
        proxyTarget: () => (host !== undefined && state.state === "running" ? { port: host.port, hostToken: host.hostToken } : undefined),
        isToolPath: roster.isToolPath,
        verifyExtensionToken: roster.verifyExtensionToken,
        grantFor: roster.grantFor,
        startAgain: async () => false,
    };
};
