import type { Logger } from "pino";
import { anyConnected } from "../ports/established.js";
import type { PanelUpstreamResolver } from "../panels/panel-upstream.js";

// Rests the workspace's autostarted apps (autostart.ts) while unused, and starts them again on a preview visit; an
// editor being open is no use of them. An app nobody looks at is still a dev server, its package manager, its bundler
// service and its log cleaner, ~500 MB measured idle on 2026-10-10, and a PC holding a dozen sandboxes holds a dozen of
// them. Only the apps the list names are rested, since the list is also what brings them back exactly as boot would; a
// server somebody started by hand is theirs. Resting stops the app's session; waking runs the same start boot does.

interface AppRestDeps {
    // The keys the autostart list names, as boot reads it.
    readonly listed: () => Promise<readonly string[]>;
    readonly running: (key: string) => boolean;
    // Whether somebody is connected to the app right now (a browser tab holding its page or hot-reload socket, however
    // it reached it: the preview proxy, a port forwarded to the owner's own localhost). Counts as a visit.
    readonly inUse: (key: string) => Promise<boolean>;
    readonly stop: (key: string) => void | Promise<void>;
    // Starts these listed apps, as boot does.
    readonly start: (keys: ReadonlySet<string>) => Promise<void>;
    // Hears the key of every app that starts, one started by hand included.
    readonly subscribeStarted: (listener: (key: string) => void) => () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
}

interface AppRest {
    // A preview of `key` was asked for. True when that woke a rested app, so the visitor can be told it is starting.
    readonly visit: (key: string) => boolean;
    // One pass of the check, as the timer runs it; exposed for tests.
    readonly check: () => Promise<void>;
    readonly rested: () => ReadonlySet<string>;
    readonly dispose: () => void;
}

const CHECK_INTERVAL_MS = 60_000;

// A failed observation cannot establish idleness. Resolve all keys together so a
// sandbox sleep check shares one listener scan and one pair of connection tables.
export const appInUse =
    (upstreamOf: PanelUpstreamResolver, connected = anyConnected) =>
    async (...keys: string[]): Promise<boolean> => {
        const apps = await Promise.all(keys.map((key) => upstreamOf(key)));
        if (apps.some((app) => "unverified" in app)) {
            return true;
        }
        const targets = apps.flatMap((app) => {
            const servers = app.state === "serving" ? [app] : app.state === "several" ? app.servers : [];
            return servers.map(({ port, host }) => ({ port, host: host ?? ("127.0.0.1" as const) }));
        });
        return targets.length > 0 && (await connected(targets));
    };

// The check's timer, armed only while a listed app may be running: with nothing to rest there is nothing to look at.
const checkTimer = (check: () => Promise<void>, logger: Pick<Logger, "warn">) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
        arm: (): void => {
            if (timer !== undefined) {
                return;
            }
            // allow(product-polling): whether a running app is in use is read off the kernel's socket table (ports/established.ts), which pushes nothing; armed only while a listed app runs, and any start arms it again.
            timer = setInterval(
                () => void check().catch((error: unknown) => logger.warn({ err: error }, "app rest: check failed")),
                CHECK_INTERVAL_MS,
            );
            // A watchdog must never hold the event loop open on its own.
            timer.unref();
        },
        disarm: (): void => {
            clearInterval(timer);
            timer = undefined;
        },
    };
};

export const startAppRest = (deps: AppRestDeps, { idleMs }: { readonly idleMs: number }): AppRest => {
    const since = Date.now();
    const visitedAt = new Map<string, number>();
    const rested = new Set<string>();
    const stopping = new Map<string, Promise<void>>();
    let underway: Promise<void> | undefined;
    const timer = checkTimer(() => check(), deps.logger);

    // Once a stop still underway has settled, so the start is never the one that is stopped.
    const wake = (key: string): void => {
        rested.delete(key);
        deps.logger.info({ app: key }, "app rest: its preview was visited, starting a rested workspace app again");
        timer.arm();
        void Promise.resolve(stopping.get(key))
            .then(() => deps.start(new Set([key])))
            .catch((error: unknown) => {
                if (!deps.running(key)) {
                    rested.add(key);
                }
                deps.logger.warn({ err: error, app: key }, "app rest: a rested app could not be started");
            });
    };

    const used = async (key: string): Promise<void> => {
        if (!deps.running(key)) {
            return;
        }
        const inUse = await deps.inUse(key).catch((error: unknown) => {
            deps.logger.warn({ err: error, app: key }, "app rest: could not tell whether a workspace app is in use");
            return true;
        });
        if (inUse) {
            visitedAt.set(key, Date.now());
        }
    };

    const checkOnce = async (): Promise<void> => {
        const listed = await deps.listed();
        for (const key of listed) {
            await used(key);
        }
        const now = Date.now();
        for (const key of listed) {
            const lastSeen = Math.max(since, visitedAt.get(key) ?? 0);
            if (rested.has(key) || !deps.running(key) || now - lastSeen < idleMs) {
                continue;
            }
            rested.add(key);
            deps.logger.info({ app: key, quietMs: now - lastSeen }, "app rest: nobody around, resting a workspace app until its preview is visited");
            // a handful of apps, stopped one after another
            const stopped = Promise.resolve()
                .then(() => deps.stop(key))
                .catch((error: unknown) => {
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
    const check = (): Promise<void> =>
        (underway ??= checkOnce().finally(() => {
            underway = undefined;
        }));
    timer.arm();
    // Whoever started it is about to look at it: a whole window of its own, and nothing left to wake.
    const unsubscribeStarted = deps.subscribeStarted((key) => {
        visitedAt.set(key, Date.now());
        rested.delete(key);
        timer.arm();
    });

    return {
        visit: (key) => {
            visitedAt.set(key, Date.now());
            if (!rested.has(key)) {
                return false;
            }
            wake(key);
            return true;
        },
        check,
        rested: () => new Set(rested),
        dispose: () => {
            timer.disarm();
            unsubscribeStarted();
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
