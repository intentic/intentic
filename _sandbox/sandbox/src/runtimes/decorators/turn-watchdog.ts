// The two deadlines a vendor loop holds its turn to: silence for the inactivity window, or the turn outliving its hard
// cap. Only the clock and the wait live here; what a loop does once one passes (cancel, kill, refuse) stays its own, since
// each vendor stops differently.

import { within } from "@intentic/base/async";
import { opt } from "../../opt.js";
import { CAP_WHILE_ACTIVE } from "../../agent/run/frames/cap-words.js";
import { LOCAL_SILENCE_MS } from "../../agent/run/decide/turn-timeouts.js";
import type { TurnSpec } from "../../agent/providers/agent-request.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";

export interface TurnTimeouts {
    readonly inactivityMs: number;
    readonly maxTurnMs: number;
    // A model server on the owner's own hardware (TurnSpec.timeouts), whose silence is more often a model still reading
    // its prompt than an outage: the silence window is a local one, and what passes it is not coded an outage.
    readonly local?: boolean;
}

// Two minutes of silence is a stuck turn; half an hour is the backstop even for one that keeps dribbling events.
export const DEFAULT_TURN_TIMEOUTS: TurnTimeouts = { inactivityMs: 120_000, maxTurnMs: 30 * 60_000 };

/** The loop's timeouts with the turn's own cap (TurnSpec.turnCapMs, the owner's setting) in place of the default. */
export const withTurnCap = (timeouts: TurnTimeouts, capMs: number | undefined): TurnTimeouts =>
    capMs === undefined || capMs <= 0 ? timeouts : { ...timeouts, maxTurnMs: capMs };

/**
 * The loop's timeouts for one turn: the turn's own cap (withTurnCap), and on local timeouts a silence window of at least
 * LOCAL_SILENCE_MS (decide/turn-timeouts.ts), long enough for a server that takes minutes to read a prompt.
 */
export const turnTimeoutsFor = (timeouts: TurnTimeouts, spec: TurnLimits): TurnTimeouts => {
    const capped = withTurnCap(timeouts, spec.turnCapMs);
    return spec.timeouts === "local" ? { ...capped, inactivityMs: Math.max(capped.inactivityMs, LOCAL_SILENCE_MS), local: true } : capped;
};

/** What of a turn's spec its watchdog reads: its own cap and whether it runs on local timeouts. */
export interface TurnLimits {
    readonly turnCapMs?: TurnSpec["turnCapMs"] | undefined;
    readonly timeouts?: TurnSpec["timeouts"] | undefined;
}

/** A turn's limits for a loop that carries them on its own turn object; undefined where the spec sets neither. */
export const turnLimitsOf = (spec: TurnLimits): TurnLimits | undefined =>
    spec.turnCapMs === undefined && spec.timeouts === undefined ? undefined : { ...opt("turnCapMs", spec.turnCapMs), ...opt("timeouts", spec.timeouts) };

// What a pull answers once the loop should stop waiting: the source finished, or a deadline passed first.
export const SETTLED: unique symbol = Symbol("turn-settled");
export const EXPIRED: unique symbol = Symbol("turn-expired");

export interface TurnWatchdog {
    // Activity seen: the inactivity deadline moves a full window out from now.
    readonly touch: () => void;
    // A wait the vendor announced (a retry's next attempt, epoch ms): silence until then plus a window is not a hang.
    readonly extendPast: (instant: number) => void;
    // The turn is waiting on the daemon (an approval card open on a person), not on the vendor: neither deadline runs
    // until every hold is released. The last release counts as activity and moves the hard cap out by the time held, so
    // an answer that took an hour does not end the turn it answered. Returns the release, which counts once.
    readonly hold: () => () => void;
    // Milliseconds until the nearer deadline, or `until` (epoch ms) if that comes first; zero or less means one passed.
    // Infinite while the clock is held and no `until` is given.
    readonly remaining: (until?: number) => number;
    // Milliseconds until the hard cap alone, whatever the silence window says: what a wait the vendor announced (a
    // retry's next attempt) must fit inside for the turn to still be running when it comes.
    readonly capRemaining: () => number;
    // Why the loop stopped waiting, read once it did: the sentence a timeout error is built around.
    readonly expiry: () => string;
    // Whether it runs on a local server's timeouts (TurnTimeouts.local).
    readonly local?: boolean;
}

// Within this of its last event a turn that hits its cap was still working, not silent.
const CAP_STILL_ACTIVE_MS = 60_000;

// Whole minutes and seconds, the grain a person reads a turn's timing at.
const duration = (ms: number): string => {
    const seconds = Math.max(0, Math.round(ms / 1_000));
    return seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
};

// Both deadlines start now: the hard cap moves only by time held, the inactivity one with every touch.
export const turnWatchdog = (timeouts: TurnTimeouts): TurnWatchdog => {
    const startedAt = Date.now();
    let turnDeadline = startedAt + timeouts.maxTurnMs;
    let inactivityDeadline = startedAt + timeouts.inactivityMs;
    let lastActivity = startedAt;
    // Holds open now, and when the first of them was taken.
    let holds = 0;
    let heldSince = startedAt;
    return {
        ...opt("local", timeouts.local === true ? true : undefined),
        touch: () => {
            lastActivity = Date.now();
            inactivityDeadline = lastActivity + timeouts.inactivityMs;
        },
        extendPast: (instant) => {
            inactivityDeadline = Math.max(inactivityDeadline, instant + timeouts.inactivityMs);
        },
        hold: () => {
            if (holds === 0) {
                heldSince = Date.now();
            }
            holds += 1;
            let released = false;
            return () => {
                if (released) {
                    return;
                }
                released = true;
                holds -= 1;
                if (holds > 0) {
                    return;
                }
                const now = Date.now();
                turnDeadline += now - heldSince;
                lastActivity = now;
                inactivityDeadline = Math.max(inactivityDeadline, now + timeouts.inactivityMs);
            };
        },
        remaining: (until = Number.POSITIVE_INFINITY) => (holds > 0 ? until : Math.min(inactivityDeadline, turnDeadline, until)) - Date.now(),
        capRemaining: () => (holds > 0 ? Number.POSITIVE_INFINITY : turnDeadline - Date.now()),
        expiry: () => {
            const now = Date.now();
            const silent = `the last event came ${duration(now - lastActivity)} ago`;
            // A cap is not silence: a turn still sending events when its time ran out says so, and one that had also gone
            // quiet says for how long, so neither reads as the other.
            if (now >= turnDeadline) {
                const quiet = now - lastActivity;
                // Said as how long the quiet lasted, never as when the turn ended: "cap after 1m 47s with nothing from
                // the loop" read as a turn that died at 1m 47s (2026-10-17).
                return quiet < CAP_STILL_ACTIVE_MS
                    ? `the turn reached its ${duration(timeouts.maxTurnMs)} ${CAP_WHILE_ACTIVE} (${silent})`
                    : `the turn reached its ${duration(timeouts.maxTurnMs)} cap, ${duration(now - startedAt)} in, the loop having sent nothing for the last ${duration(quiet)}`;
            }
            if (now >= inactivityDeadline) {
                const limit =
                    timeouts.local === true
                        ? `the ${duration(timeouts.inactivityMs)} a model server on your own hardware is given to answer (it may still have been reading the prompt)`
                        : `the ${duration(timeouts.inactivityMs)} silence limit`;
                return `nothing arrived for ${duration(now - lastActivity)}, past ${limit}, ${duration(now - startedAt)} into the turn`;
            }
            return `the loop's own deadline passed ${duration(now - startedAt)} into the turn (${silent})`;
        },
    };
};

/**
 * What an expired watchdog ends a turn with, the same for every loop: silence past its window is a provider that stopped
 * answering mid-turn, coded `provider-outage` so the daemon re-runs it on backoff, except on a local server's timeouts,
 * where it is more often a model still reading a prompt too long for it: left uncoded, so the turn waits for a person's
 * Continue rather than being re-run on a timer into the same wait (decide/turn-timeouts.ts). The hard cap is the turn's
 * own ceiling, coded `turn-cap` as the Claude Code loop's is, its work perhaps half done: carried on by itself where the
 * turn was still working (agent/run/frames/cap-continuation.ts), the next move the user's otherwise. `said` puts the
 * loop's own words around why it stopped. 2026-10-25: Muse called both an outage, OpenCode threw the cap uncoded, and
 * ACP and Pi coded neither.
 */
type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

export const expiredFrame = (clock: Pick<TurnWatchdog, "capRemaining" | "expiry" | "local">, said: (why: string) => string): ErrorFrame => {
    const capped = clock.capRemaining() <= 0;
    const code: ErrorFrame["code"] = capped ? "turn-cap" : clock.local === true ? undefined : "provider-outage";
    return { kind: "error", ...opt("code", code), message: said(clock.expiry()), own: true };
};

// How long a wait on a held clock sleeps before it looks again. A timer cannot be set for ever, and the release restarts
// the silence window a whole window out, so a look this often re-arms well before the next deadline.
const HELD_LOOK_MS = 1_000;

// The timer for a wait of `ms`: a held clock's endless wait becomes a look again.
const timerFor = (ms: number): number => (Number.isFinite(ms) ? Math.max(0, ms) : HELD_LOOK_MS);

// A loop's idle wait: parked until a producer wakes it or the time runs out, whichever is first. A wake with nothing
// parked is dropped, since the loop re-reads its queue before it parks again.
export interface IdleWait {
    readonly wake: () => void;
    readonly park: (ms: number) => Promise<void>;
}

export const idleWait = (): IdleWait => {
    const idle = (): void => {};
    let resolveWake: () => void = idle;
    return {
        wake: () => resolveWake(),
        park: async (ms) => {
            await within(
                new Promise<void>((resolve) => {
                    resolveWake = resolve;
                }),
                ms,
                undefined,
            );
            resolveWake = idle;
        },
    };
};

// The next item producers pushed, pulled under the turn's deadlines: each item taken is activity, SETTLED once the source
// says it is done with nothing left queued, EXPIRED when a deadline (or `until`, e.g. an abort's grace) passes first.
export const watchedPull =
    <T>(source: {
        readonly take: () => T | undefined;
        readonly settled: () => boolean;
        readonly clock: TurnWatchdog;
        readonly wait: IdleWait;
        readonly until?: () => number | undefined;
    }): (() => Promise<T | typeof SETTLED | typeof EXPIRED>) =>
    async () => {
        for (;;) {
            const item = source.take();
            if (item !== undefined) {
                source.clock.touch();
                return item;
            }
            if (source.settled()) {
                return SETTLED;
            }
            const ms = source.clock.remaining(source.until?.());
            if (ms <= 0) {
                return EXPIRED;
            }
            await source.wait.park(timerFor(ms));
        }
    };

// One pull from a vendor stream raced against the turn's nearer deadline; a pull that loses keeps running, so the caller
// owns catching it. The deadline is read again whenever the timer fires rather than trusted: a hold taken or released
// while the pull waits moves it.
export const beforeDeadline = async <T>(pending: Promise<T>, clock: TurnWatchdog): Promise<T | typeof EXPIRED> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<typeof EXPIRED>((resolve) => {
        const look = (): void => {
            timer = setTimeout(() => (clock.remaining() <= 0 ? resolve(EXPIRED) : look()), timerFor(clock.remaining()));
        };
        look();
    });
    const result = await Promise.race([pending, expired]);
    clearTimeout(timer);
    return result;
};
