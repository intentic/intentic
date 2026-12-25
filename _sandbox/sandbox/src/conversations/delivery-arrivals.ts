import type { ProjectDeliveryDeps } from "./land/project-delivery.js";

// When project delivery tries the lands waiting for a machine again: the moment the hub announces the connected machines
// changed (`hostsChanged`, the runtime feed's `hosts` domain) and one that can take them arrived, and every few minutes
// regardless while any wait (a machine that was connected all along may have just had the folder attached, or its agent
// updated). Nothing waits, nothing is armed: the 60 s fallback timer this replaced woke an idle sandbox every minute to
// find an empty queue (2026-12-07; the timer alone looked every 15 s before 2026-10-20).

// How often waiting lands are tried again whatever happened, while any wait: a retry backoff for what no announcement says.
export const RETRY_EVERY_MS = 5 * 60_000;

export interface WaitingLandsDeps extends Pick<ProjectDeliveryDeps, "hostsChanged" | "logger"> {
    // The connected machines that can take a delivery now.
    readonly ready: () => readonly string[];
    // How many lands wait, as the book last read or wrote it: no file is read while nothing waits.
    readonly waiting: () => number;
    // Every waiting land tried again, in the order they were queued.
    readonly retry: () => Promise<void>;
    readonly now: () => number;
}

export interface WaitingLands {
    // Listens for arrivals; answers the stop, which also disarms a retry still to come.
    readonly start: () => () => void;
    // Lands may wait now (a land just queued, the book just read): the retry is armed if any do.
    readonly waitingAgain: () => void;
}

export const waitingLands = (deps: WaitingLandsDeps): WaitingLands => {
    let seen: ReadonlySet<string> = new Set();
    let retriedAt = 0;
    let checking = false;
    // A machine that arrived while a retry ran, which had already found it away: tried again as that retry ends.
    let missed = false;
    let started = false;
    let retry: { readonly at: number; readonly timer: NodeJS.Timeout } | undefined;
    const look = (): void => {
        void check().catch((cause: unknown) => deps.logger.warn({ err: cause }, "project delivery: waiting lands were not tried again"));
    };
    // A retry backoff, armed only while a land waits: a one-shot, never a beat.
    const waitingAgain = (): void => {
        if (!started || deps.waiting() === 0) {
            return;
        }
        const at = Date.now() + Math.max(0, retriedAt + RETRY_EVERY_MS - deps.now());
        if (retry !== undefined && retry.at <= at) {
            return;
        }
        clearTimeout(retry?.timer);
        const timer = setTimeout(() => {
            retry = undefined;
            look();
        }, at - Date.now());
        timer.unref();
        retry = { at, timer };
    };
    async function check(): Promise<void> {
        const ready = new Set(deps.ready());
        const arrived = missed || [...ready].some((host) => !seen.has(host));
        seen = ready;
        missed = checking && arrived;
        if (checking || deps.waiting() === 0) {
            return;
        }
        if (!arrived && deps.now() - retriedAt < RETRY_EVERY_MS) {
            waitingAgain();
            return;
        }
        checking = true;
        retriedAt = deps.now();
        await deps.retry().finally(() => {
            checking = false;
            if (missed) {
                look();
            } else {
                waitingAgain();
            }
        });
    }
    return {
        start: () => {
            started = true;
            const unhosts = deps.hostsChanged?.(look) ?? (() => undefined);
            return () => {
                started = false;
                unhosts();
                clearTimeout(retry?.timer);
                retry = undefined;
            };
        },
        waitingAgain,
    };
};
