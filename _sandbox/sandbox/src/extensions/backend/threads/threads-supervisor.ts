import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createBackoff, Delayer, within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionHealth } from "@intentic/extension-api";
import { extensionApiVersion } from "@intentic/extension-api/protocol";
import type { Logger } from "pino";
import { invalidateContributions } from "../../../capabilities/contributions.js";
import type { ExtensionHost } from "../../../capabilities/extension-inventory/installed-extensions.js";
import { opt } from "../../../opt.js";
import type { HostedService, HostedServiceStatus, ProcessHost } from "../../../processes/service-processes.js";
import { detachedStamp } from "../../../seams/workload-stamp.js";
import { buildId } from "../../../version.js";
import { childEnv } from "../../../workload/child-env.js";
import { killGroup } from "../../../workload/process-group.js";
import { spawnAs } from "../../../workload/workload-class.js";
import {
    BACKEND_CONFIG_ENV,
    BACKEND_HOST_HEADER,
    type BackendDeviceConfig,
    type BackendExtensionStatus,
    type BackendHealth,
    type BackendReload,
    type HostedProcess,
    type HostPush,
} from "../backend-host-config.js";
import { forwardHostOutput, untilListening } from "../backend-proxy.js";
import { type BackendRoster, bundleDigest, type CollectedBackends, hostKeyOf, sweepWhileWatched } from "../backend-roster.js";
import type { ExtensionBackend, ExtensionBackendState } from "../backend-supervisor.js";
import { type ExtensionHomes, keepExtensionHomes, readExtensionHomes } from "./extension-homes.js";
import type { Placement } from "./thread-host.js";

/* THE DAEMON'S SIDE OF THE REBUILT EXTENSION HOST (threads/backend-threads-main.ts): starts its process, tells it what to
 * run, hears what became of each, and keeps on disk what had to leave the shared thread. What an extension does is the
 * host's to answer for, so a change here is one message and never a restart, and the process is only started again when it
 * died. A host that cannot start at all is given up on, and today's takes over (threaded-backend.ts). */

const START_TIMEOUT_MS = 15_000;
const RESTART_DEBOUNCE_MS = 300;
// A host that ran this long and died starts at the bottom of the ladder again.
const STABLE_MS = 60_000;
// How often it may fail to start before today's host runs the extensions instead.
const STARTS_TRIED = 2;

export interface ThreadsBackendOptions {
    readonly roster: BackendRoster;
    // It cannot start here.
    readonly gaveUp: (why: string) => void;
    readonly startTimeoutMs?: number | undefined;
    // The host's entry and the Node that runs it, for a test that bundled one.
    readonly command?: { readonly file: string; readonly args: readonly string[] } | undefined;
}

export type ThreadsBackend = ExtensionBackend & { readonly processes: ProcessHost };

interface LiveHost {
    readonly child: ChildProcess;
    port: number;
    readonly hostToken: string;
    readonly workspaceRoot: string;
    readonly startedAt: number;
    // What it was last told to run.
    key: string;
    able: boolean;
    health: BackendHealth;
}

// What it is told to run, and the code of each as it was when it was told.
interface Wanted {
    readonly reload: BackendReload;
    readonly key: string;
    readonly codes: ReadonlyMap<string, string>;
}

const hostCommand = () => ({ file: process.execPath, args: [fileURLToPath(new URL("./backend-threads-main.js", import.meta.url))] });

const NOTHING: BackendHealth = { ok: true, extensions: [], processes: [] };

export const createThreadsBackend = (services: () => ExtensionHost, daemonPort: number, logger: Logger, options: ThreadsBackendOptions): ThreadsBackend => {
    const { roster, gaveUp, startTimeoutMs = START_TIMEOUT_MS, command = hostCommand() } = options;
    // Between start() and stop().
    let desired = false;
    let givenUp = false;
    const wanting = (): boolean => desired && !givenUp;
    let failedStarts = 0;
    let host: LiveHost | undefined;
    let collected: CollectedBackends | undefined;
    let hosted: readonly HostedService[] = [];
    // Why no host runs, when one should.
    let trouble: string | undefined;
    let homes: Promise<ExtensionHomes> | undefined;
    let codes: ReadonlyMap<string, string> = new Map();
    // Each backend's own account of itself, as of the last sweep.
    let accounts: ReadonlyMap<string, ExtensionHealth> = new Map();
    let retry: NodeJS.Timeout | undefined;
    let stopSweep = (): void => undefined;
    const debounce = new Delayer<void>(RESTART_DEBOUNCE_MS);
    const ladder = createBackoff({ floorMs: 1_000, capMs: 30_000, stableMs: STABLE_MS });
    const listeners = new Set<() => void>();

    let state: ExtensionBackendState = { state: "stopped", extensions: [] };
    const reckoned = (): ExtensionBackendState => {
        const reported = collected?.reported ?? [];
        if (!desired || collected === undefined || collected.runnable.length === 0) {
            return trouble === undefined ? { state: "stopped", extensions: reported } : { state: "error", detail: trouble, extensions: reported };
        }
        if (host === undefined || host.port === 0) {
            return trouble === undefined ? { state: "starting", extensions: reported } : { state: "error", detail: trouble, extensions: reported };
        }
        const said = new Set(host.health.extensions.map((row) => row.id));
        // Told to run and not heard of yet.
        const awaited = collected.runnable.filter(({ id }) => !said.has(id)).map(({ id }): BackendExtensionStatus => ({ id, state: "starting" }));
        const rows = host.health.extensions.map((row): BackendExtensionStatus => ({ ...row, ...opt("health", row.state === "running" ? accounts.get(row.id) : undefined) }));
        return { state: "running", extensions: [...rows, ...awaited, ...reported] };
    };
    const changed = (): void => {
        state = reckoned();
        // oxlint-disable-next-line unicorn/no-useless-spread -- The spread snapshots the listeners, each of which may remove itself.
        for (const listener of [...listeners]) {
            listener();
        }
    };

    const kept = (): Promise<ExtensionHomes> => (homes ??= readExtensionHomes(services().config.historyRoot));

    // Remembers what the host says left the shared thread or is off, by the code it was seen with, and forgets what it
    // no longer says that of. One it does not run now is left as it was.
    const remember = async (health: BackendHealth): Promise<void> => {
        const before = await kept();
        const next: Record<string, ExtensionHomes[string]> = { ...before };
        for (const { id, runsIn, movedOut, off } of [
            ...health.extensions,
            ...(health.processes ?? []).map((each) => ({ id: each.key, runsIn: each.runsIn, movedOut: each.movedOut, off: each.off })),
        ]) {
            const code = codes.get(id);
            if (code === undefined) {
                continue;
            }
            if (movedOut === undefined && off === undefined && runsIn !== "process") {
                delete next[id];
            } else if (runsIn === "thread" || runsIn === "process") {
                next[id] = { code, home: runsIn, movedOut, off };
            }
        }
        if (JSON.stringify(next) !== JSON.stringify(before)) {
            homes = Promise.resolve(next);
            await keepExtensionHomes(services().config.historyRoot, next);
        }
    };

    const wantedNow = async (): Promise<Wanted> => {
        const extensions = collected?.runnable ?? [];
        const seen = new Map<string, string>();
        const processes = await Promise.all(
            hosted.map(async ({ key, extension, outside, module, dir, env, log, run }): Promise<HostedProcess> => {
                const bundle = await bundleDigest(dir, module);
                seen.set(key, `${bundle} ${buildId()}`);
                return { key, log, outside, run, program: { extension, dir, module, bundle, env } };
            }),
        );
        // The bundle, and this build: what the image carries is many files, and only the first is digested.
        for (const { id, bundle } of extensions) {
            seen.set(id, `${bundle} ${buildId()}`);
        }
        const placed: Record<string, Placement> = {};
        for (const [id, { code, ...placement }] of Object.entries(await kept())) {
            if (seen.get(id) === code) {
                placed[id] = placement;
            }
        }
        const outside = collected?.outside ?? [];
        return {
            reload: { extensions, threads: { outside, placed, processes } },
            key: JSON.stringify([hostKeyOf(services().workspace.root, extensions), outside, processes]),
            codes: seen,
        };
    };

    const kill = (): void => {
        if (host !== undefined) {
            killGroup(host.child);
            host = undefined;
        }
    };

    const failedToStart = (why: string): void => {
        failedStarts += 1;
        if (failedStarts >= STARTS_TRIED) {
            givenUp = true;
            gaveUp(why);
            changed();
            return;
        }
        retryLater(0);
    };

    const retryLater = (ranMs: number): void => {
        clearTimeout(retry);
        retry = setTimeout(() => void apply(), ladder.next(ranMs));
    };

    const spawnHost = async ({ reload, key }: Wanted): Promise<void> => {
        const hostToken = randomBytes(32).toString("hex");
        const workspaceRoot = services().workspace.root;
        const config: BackendDeviceConfig = {
            port: 0,
            hostToken,
            daemonUrl: `http://127.0.0.1:${daemonPort}`,
            workspaceRoot,
            apiVersion: extensionApiVersion,
            ...reload,
        };
        const child = spawnAs({ class: "service" }, command.file, command.args, {
            // Stamped as today's host is, so the boot sweep ends one an earlier daemon left. Its threads share libuv's one
            // pool, so a few of them waiting for a slow mount must not be all of it.
            env: { ...childEnv({ ...process.env, UV_THREADPOOL_SIZE: "8", GOMAXPROCS: "4" }), ...detachedStamp("backend-host"), [BACKEND_CONFIG_ENV]: JSON.stringify(config) },
            detached: true,
            stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
        forwardHostOutput(child, logger);
        const spawned: LiveHost = { child, port: 0, hostToken, workspaceRoot, startedAt: Date.now(), key, able: false, health: NOTHING };
        host = spawned;
        changed();
        child.on("message", (message) => {
            if (typeof message === "number" || host !== spawned) {
                return;
            }
            // SAFETY: the host is this build's own child, which sends its port and then only this.
            const { health, able } = message as HostPush;
            spawned.health = health;
            if (able && !spawned.able) {
                spawned.able = true;
                failedStarts = 0;
            }
            remember(health).catch((error: unknown) => logger.warn({ err: error }, "extensions: where each runs could not be kept, so a restart finds out again"));
            changed();
        });
        const over = (why: string): void => {
            if (host !== spawned) {
                return;
            }
            // Whatever it started may outlive it, in its group.
            killGroup(child);
            host = undefined;
            trouble = `the extension host ended (${why})`;
            changed();
            if (spawned.able) {
                retryLater(Date.now() - spawned.startedAt);
            } else {
                failedToStart(trouble);
            }
        };
        child.on("error", (error) => over(error.message));
        child.on("exit", (code, signal) => over(signal ?? `exit ${String(code)}`));
        const up = await untilListening(spawned, new AbortController().signal, startTimeoutMs);
        if (!up && host === spawned) {
            over(`it did not listen within ${String(startTimeoutMs / 1_000)} s`);
            return;
        }
        if (host === spawned) {
            trouble = undefined;
            changed();
        }
    };

    const ask = async (to: LiveHost, path: string, body?: object): Promise<Response> =>
        await fetch(`http://127.0.0.1:${to.port}${path}`, {
            headers: { [BACKEND_HOST_HEADER]: to.hostToken, "content-type": "application/json" },
            signal: AbortSignal.timeout(startTimeoutMs),
            ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        });

    const applyOnce = async (): Promise<void> => {
        const wanted = await wantedNow();
        if (!wanting()) {
            return;
        }
        codes = wanted.codes;
        clearTimeout(retry);
        if (host !== undefined && host.workspaceRoot !== services().workspace.root) {
            kill();
        }
        if (wanted.reload.extensions.length === 0 && hosted.length === 0) {
            kill();
            trouble = undefined;
            changed();
            return;
        }
        const running = host;
        if (running === undefined) {
            await spawnHost(wanted);
            return;
        }
        if (running.key === wanted.key) {
            changed();
            return;
        }
        try {
            const answer = await ask(running, "/reload", wanted.reload);
            if (!answer.ok) {
                throw new Error(`it answered ${String(answer.status)}: ${await answer.text()}`);
            }
            // SAFETY: the host is this build's own child, which answers a reload with its BackendHealth.
            const health = (await answer.json()) as BackendHealth;
            running.key = wanted.key;
            if (host === running) {
                running.health = health;
                changed();
            }
        } catch (error) {
            // Its main thread runs none of their code, so one that does not answer is broken itself.
            logger.warn({ err: error }, "extensions: the extension host did not take a change; starting it over");
            if (host === running) {
                kill();
                await spawnHost(wanted);
            }
        }
    };

    // One at a time, and once more for whatever moved meanwhile.
    let applying: Promise<void> | undefined;
    let again = false;
    const apply = (): Promise<void> => {
        if (applying !== undefined) {
            again = true;
            return applying;
        }
        applying = (async () => {
            do {
                again = false;
                await applyOnce();
            } while (again && wanting());
        })()
            .catch((error: unknown) => logger.error({ err: error }, "extensions: the extension host could not be told what to run"))
            .finally(() => {
                applying = undefined;
            });
        return applying;
    };

    let converges = 0;
    const converge = async (): Promise<void> => {
        converges += 1;
        const mine = converges;
        try {
            const next = await roster.collect();
            if (mine !== converges || !desired) {
                return;
            }
            collected = next;
            roster.adopt(next);
        } catch (error) {
            // Nothing learnt, so nothing to change: a host already running keeps what it was given.
            if (mine === converges && desired && host === undefined) {
                trouble = errorMessage(error);
                changed();
            }
            return;
        }
        changed();
        await apply();
        // What each says of itself, once it serves; the sweep repeats it while somebody looks.
        void settled().then(sweep);
    };

    const starting = (): boolean => state.state === "starting" || (state.state === "running" && state.extensions.some((row) => row.state === "starting"));
    // Until nothing it is asked about is starting any more, or it was waited for long enough.
    const settled = async (busy: () => boolean = starting): Promise<void> => {
        const until = Date.now() + startTimeoutMs;
        while (wanting() && busy() && Date.now() < until) {
            const moved = Promise.withResolvers<void>();
            listeners.add(moved.resolve);
            await within(moved.promise, until - Date.now(), undefined);
            listeners.delete(moved.resolve);
        }
    };

    const sweep = async (): Promise<void> => {
        const running = host;
        if (running === undefined || running.port === 0) {
            return;
        }
        try {
            const answer = await ask(running, "/health?deep=1");
            // SAFETY: as for a reload.
            const health = (await answer.json()) as BackendHealth;
            if (host === running && answer.ok) {
                accounts = new Map(health.extensions.flatMap((row) => (row.health === undefined ? [] : [[row.id, row.health] as const])));
                changed();
            }
        } catch (error) {
            logger.info({ err: error }, "extension host health sweep got no answer; its exit or the next sweep says more");
        }
    };

    return {
        start: async () => {
            desired = true;
            stopSweep();
            stopSweep = sweepWhileWatched(sweep);
            await converge();
            await settled();
        },
        restart: () => {
            // The extension set may have moved, which is what the contribution inventory is built from.
            invalidateContributions();
            if (desired) {
                void debounce.trigger(converge);
            }
        },
        respawn: async () => {
            if (desired) {
                kill();
                changed();
                await converge();
                await settled();
            }
        },
        stop: () => {
            desired = false;
            converges += 1;
            debounce.cancel();
            clearTimeout(retry);
            stopSweep();
            kill();
            collected = undefined;
            trouble = undefined;
            changed();
        },
        status: () => state,
        onStateChange: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        statusOf: (id) => state.extensions.find((row) => row.id === id),
        proxyTarget: () => (host !== undefined && state.state === "running" ? { port: host.port, hostToken: host.hostToken } : undefined),
        isToolPath: roster.isToolPath,
        verifyExtensionToken: roster.verifyExtensionToken,
        grantFor: roster.grantFor,
        startAgain: async (id, processes) => {
            const running = host;
            if (running === undefined || running.port === 0) {
                return false;
            }
            let started = false;
            // In turn, so the last answer is how all of them stand.
            for (const what of [{ id }, ...processes.map((process) => ({ process }))]) {
                const answer = await ask(running, "/start-again", what);
                if (answer.ok) {
                    started = true;
                    // SAFETY: as for a reload.
                    running.health = (await answer.json()) as BackendHealth;
                }
            }
            changed();
            const asked = (): boolean =>
                state.extensions.some((row) => row.id === id && row.state === "starting") || (running.health.processes ?? []).some((each) => processes.includes(each.key) && each.state === "starting");
            await settled(asked);
            return started;
        },
        processes: {
            run: (wanted) => {
                hosted = wanted;
                if (desired) {
                    void apply();
                }
            },
            statusOf: (key): HostedServiceStatus | undefined => host?.health.processes?.find((each) => each.key === key),
            onChange: (listener) => {
                listeners.add(listener);
                return () => void listeners.delete(listener);
            },
            able: () => !givenUp,
        },
    };
};
