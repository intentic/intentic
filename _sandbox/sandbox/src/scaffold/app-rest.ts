import type { Logger } from "pino";
import type { PanelUpstream } from "../panels/panel-upstream.js";

// Rests the workspace's autostarted apps (autostart.ts) while unused, and starts them again on a preview visit.
// Legacy callers can also use editor presence to keep them warm. An app nobody looks at is still a dev server,
// its package manager, its bundler service and its log cleaner, ~500 MB measured idle on 2026-10-10, and a PC holding a
// dozen sandboxes holds a dozen of them. Only the apps the list names are rested, since the list is also what brings
// them back exactly as boot would; a server somebody started by hand is theirs.
// - consumerOnly uses each app's visits and connections; otherwise editor presence also resets the quiet streak
// - resting stops the app's session; waking runs the same start the list's boot does

export interface AppRestDeps {
    readonly connected: () => number;
    // Called on every change of who is connected.
    readonly subscribeConnected: (listener: () => void) => () => void;
    // The keys the autostart list names, as boot reads it.
    readonly listed: () => Promise<readonly string[]>;
    readonly running: (key: string) => boolean;
    // Whether somebody is connected to the app right now (a browser tab holding its page or hot-reload socket, however
    // it reached it: the preview proxy, a port forwarded to the owner's own localhost). Counts as a visit.
    readonly inUse?: (key: string) => Promise<boolean>;
    readonly stop: (key: string) => void | Promise<void>;
    // Starts these listed apps, as boot does.
    readonly start: (keys: ReadonlySet<string>) => Promise<void>;
    // Called whenever any app starts (a panel's own start included), so the check runs again; absent, only a start of
    // this rest's own arms it.
    readonly subscribeStarted?: (listener: () => void) => () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
}

export interface AppRest {
    // A preview of `key` was asked for. True when that woke a rested app, so the visitor can be told it is starting.
    readonly visit: (key: string) => boolean;
    // One pass of the check, as the timer runs it; exposed for tests.
    readonly check: () => Promise<void>;
    readonly rested: () => ReadonlySet<string>;
    readonly dispose: () => void;
}

const CHECK_INTERVAL_MS = 60_000;

export interface AppUseDeps {
    // The port the daemon handed the app, while it runs one.
    readonly assigned: (key: string) => number | undefined;
    // What the app's preview serves (panels/panel-upstream.ts), read off the listening sockets.
    readonly upstreamOf: (key: string) => Promise<PanelUpstream>;
    // Whether anything holds a connection to any of these ports (ports/established.ts).
    readonly connected: (ports: readonly number[]) => Promise<boolean>;
}

// The ports an app's preview resolves to: the one it serves, or each package's server when it runs several. Only the
// servers found under the app's own directory, never every listener in the sandbox.
const servedPorts = (upstream: PanelUpstream): number[] =>
    upstream.state === "serving" ? [upstream.port] : upstream.state === "several" ? upstream.servers.map((server) => server.port) : [];

// `inUse` for apps the daemon starts on a port it assigns. A dev server that ignores PORT and binds its own is served
// by the preview on that port, so a tab holding it is connected there, not to the assigned port. The assigned port is
// asked first because asking it needs no listener scan, and most apps take the port they are handed.
export const appInUse =
    (deps: AppUseDeps) =>
    async (key: string): Promise<boolean> => {
        const assigned = deps.assigned(key);
        if (assigned !== undefined && (await deps.connected([assigned]))) {
            return true;
        }
        const served = servedPorts(await deps.upstreamOf(key)).filter((port) => port !== assigned);
        return served.length > 0 && (await deps.connected(served));
    };

// The check's timer, armed only while a listed app may be running: with nothing to rest there is nothing to look at.
const checkTimer = (check: () => Promise<void>, everyMs: number, logger: Pick<Logger, "warn">) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
        arm: (): void => {
            if (timer !== undefined) {
                return;
            }
            // allow(product-polling): whether a running app is in use is read off the kernel's socket table (ports/established.ts), which pushes nothing; armed only while a listed app runs, and any start arms it again.
            timer = setInterval(() => void check().catch((error: unknown) => logger.warn({ err: error }, "app rest: check failed")), everyMs);
            // A watchdog must never hold the event loop open on its own.
            timer.unref();
        },
        disarm: (): void => {
            clearInterval(timer);
            timer = undefined;
        },
    };
};

export const startAppRest = (deps: AppRestDeps, options: { readonly idleMs: number; readonly checkMs?: number; readonly consumerOnly?: boolean }): AppRest => {
    let quietSince = Date.now();
    const visitedAt = new Map<string, number>();
    const rested = new Set<string>();
    const stopping = new Map<string, Promise<void>>();
    let underway: Promise<void> | undefined;
    const timer = checkTimer(() => check(), options.checkMs ?? CHECK_INTERVAL_MS, deps.logger);

    const wake = (keys: ReadonlySet<string>, why: string): void => {
        if (keys.size === 0) {
            return;
        }
        const waking = new Set(keys);
        for (const key of waking) {
            rested.delete(key);
        }
        deps.logger.info({ apps: [...waking], why }, "app rest: starting rested workspace apps again");
        timer.arm();
        const starting = stopping.size === 0 ? deps.start(waking) : Promise.all([...waking].map((key) => stopping.get(key))).then(() => deps.start(waking));
        void starting.catch((error: unknown) => {
            for (const key of waking) {
                if (!deps.running(key)) {rested.add(key);}
            }
            deps.logger.warn({ err: error, apps: [...waking] }, "app rest: rested apps could not be started");
        });
    };

    const used = async (key: string): Promise<void> => {
        if (!deps.running(key)) {return;}
        const inUse = await deps.inUse?.(key).catch((error: unknown) => {
            deps.logger.warn({ err: error, app: key }, "app rest: could not tell whether a workspace app is in use");
            return true;
        });
        if (inUse === true) {visitedAt.set(key, Date.now());}
    };

    const checkOnce = async (): Promise<void> => {
        if (options.consumerOnly !== true && deps.connected() > 0) {
            quietSince = Date.now();
            return;
        }
        const listed = await deps.listed();
        // Read again after the await: somebody may have connected while the list was read.
        if (options.consumerOnly !== true && deps.connected() > 0) {
            quietSince = Date.now();
            return;
        }
        for (const key of listed) {
            await used(key);
        }
        const now = Date.now();
        for (const key of listed) {
            const lastSeen = Math.max(quietSince, visitedAt.get(key) ?? 0);
            if (rested.has(key) || !deps.running(key) || now - lastSeen < options.idleMs) {
                continue;
            }
            rested.add(key);
            deps.logger.info({ app: key, quietMs: now - lastSeen }, "app rest: nobody around, resting a workspace app until somebody is");
            // a handful of apps, stopped one after another
            const stopped = Promise.resolve().then(() => deps.stop(key)).catch((error: unknown) => {
                rested.delete(key);
                deps.logger.warn({ err: error, app: key }, "app rest: could not stop a workspace app");
            });
            stopping.set(key, stopped);
            await stopped;
            stopping.delete(key);
        }
        if (!listed.some((key) => deps.running(key))) {
            timer.disarm();
        }
    };
    const check = (): Promise<void> => (underway ??= checkOnce().finally(() => { underway = undefined; }));
    timer.arm();
    const unsubscribeStarted = deps.subscribeStarted?.(timer.arm);

    const unsubscribe = deps.subscribeConnected(() => {
        if (options.consumerOnly !== true && deps.connected() > 0) {
            quietSince = Date.now();
            wake(rested, "somebody connected");
        }
    });

    return {
        visit: (key) => {
            visitedAt.set(key, Date.now());
            if (!rested.has(key)) {
                return false;
            }
            wake(new Set([key]), "its preview was visited");
            return true;
        },
        check,
        rested: () => new Set(rested),
        dispose: () => {
            timer.disarm();
            unsubscribe();
            unsubscribeStarted?.();
        },
    };
};

// The one running in this daemon, for the preview door that is opened before the apps are: a visit before it exists
// (or in a daemon that rests nothing) wakes nothing.
let current: AppRest | undefined;

export const installAppRest = (rest: AppRest): (() => void) => {
    current = rest;
    return () => {
        if (current === rest) {
            current = undefined;
        }
        rest.dispose();
    };
};

export const visitWorkspaceApp = (key: string): boolean => current?.visit(key) ?? false;
