// The two deadlines a vendor loop holds its turn to: silence for the inactivity window, or the turn outliving its hard
// cap. Only the clock and the wait live here; what a loop does once one passes (cancel, kill, refuse) stays its own, since
// each vendor stops differently.

import { opt } from "../../opt.js";
import { loopDeafMs } from "../../system/resources/loop/loop-deaf.js";
import { coveredMs, memoryHeldSince, type Span } from "../../seams/turn-time/turn-waits.js";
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
    // The conversation whose turn it is: what the sandbox's memory gate held its commands is no part of its cap.
    readonly conversationId?: string;
}

// Two minutes of silence is a stuck turn; half an hour is the backstop even for one that keeps dribbling events.
export const DEFAULT_TURN_TIMEOUTS: TurnTimeouts = { inactivityMs: 120_000, maxTurnMs: 30 * 60_000 };

// The longest a running command keeps the turn's silence clock still, whatever time limit its call asked for (0 asks for
// none) or where the vendor names none: a command still silent past this is read as stuck, as any silence is.
export const FOREGROUND_COMMAND_MAX_MS = 20 * 60_000;

/** The loop's timeouts with the turn's own cap (TurnSpec.turnCapMs) in place of the default, for the turn's conversation. */
export const withTurnCap = (timeouts: TurnTimeouts, { turnCapMs, conversationId }: TurnLimits): TurnTimeouts => ({
    ...timeouts,
    ...(turnCapMs === undefined || turnCapMs <= 0 ? {} : { maxTurnMs: turnCapMs }),
    ...opt("conversationId", conversationId),
});

/**
 * The loop's timeouts for one turn: the turn's own cap (withTurnCap), and on local timeouts a silence window of at least
 * LOCAL_SILENCE_MS (decide/turn-timeouts.ts), long enough for a server that takes minutes to read a prompt.
 */
export const turnTimeoutsFor = (timeouts: TurnTimeouts, spec: TurnLimits): TurnTimeouts => {
    const capped = withTurnCap(timeouts, spec);
    return spec.timeouts === "local" ? { ...capped, inactivityMs: Math.max(capped.inactivityMs, LOCAL_SILENCE_MS), local: true } : capped;
};

/** What of a turn's spec its watchdog reads: its own cap, whether it runs on local timeouts, and whose turn it is. */
export interface TurnLimits {
    readonly turnCapMs?: TurnSpec["turnCapMs"] | undefined;
    readonly timeouts?: TurnSpec["timeouts"] | undefined;
    readonly conversationId?: TurnSpec["conversationId"] | undefined;
}

/** A turn's limits for a loop that carries them on its own turn object; undefined where the spec sets none. */
export const turnLimitsOf = (spec: TurnLimits): TurnLimits | undefined =>
    spec.turnCapMs === undefined && spec.timeouts === undefined && spec.conversationId === undefined
        ? undefined
        : { ...opt("turnCapMs", spec.turnCapMs), ...opt("timeouts", spec.timeouts), ...opt("conversationId", spec.conversationId) };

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
    // Calls `listener` whenever the nearer deadline comes back or moves sooner, the moves a wait armed on `remaining()`
    // would otherwise miss: the last hold released (an endless wait becomes a finite one), or a touch pulling in a
    // silence window an announced wait had pushed out. Every other move puts the deadline later, which the wait finds when
    // its timer fires and it reads the clock again (whenDue). Returns the unsubscribe.
    readonly onSooner: (listener: () => void) => () => void;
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

// Both deadlines start now: the hard cap moves only by time held, the inactivity one with every touch, and by whatever of
// its window this process stood still and could not have heard anything (loop-deaf.ts).
//
// Time held is what `hold` held, and what the memory gate did (2026-12-25): a turn's command waiting for the sandbox's
// memory is the sandbox's time, not the model's, and one night three turns in a row of one conversation ended at the
// 30-minute cap with 13 to 14 of those minutes spent held there (galaxy-32ud).
export const turnWatchdog = (timeouts: TurnTimeouts): TurnWatchdog => {
    const startedAt = Date.now();
    const heldSpans: Span[] = [];
    const turnDeadline = (): number =>
        startedAt +
        timeouts.maxTurnMs +
        coveredMs(timeouts.conversationId === undefined ? heldSpans : [...heldSpans, ...memoryHeldSince(timeouts.conversationId, startedAt)]);
    let inactivityDeadline = startedAt + timeouts.inactivityMs;
    // What the process had stood still for when that deadline was set.
    let deafBefore = loopDeafMs();
    let lastActivity = startedAt;
    const deafMs = (): number => loopDeafMs() - deafBefore;
    const silentUntil = (): number => inactivityDeadline + deafMs();
    const setSilence = (deadline: number): void => {
        inactivityDeadline = deadline;
        deafBefore = loopDeafMs();
    };
    // Holds open now, and when the first of them was taken.
    let holds = 0;
    let heldSince = startedAt;
    const listeners = new Set<() => void>();
    const sooner = (): void => {
        // The listeners as they stand now: one that re-arms subscribes again, and a Set iterated live would call that
        // new subscription in the same pass, again and again.
        const told = Array.from(listeners);
        for (const listener of told) {
            listener();
        }
    };
    return {
        ...opt("local", timeouts.local === true ? true : undefined),
        touch: () => {
            const before = silentUntil();
            lastActivity = Date.now();
            setSilence(lastActivity + timeouts.inactivityMs);
            // Sooner only after an announced wait pushed the window out (a foreground shell, a retry): every other touch
            // moves it later, so the frames a turn streams tell nobody.
            if (holds === 0 && inactivityDeadline < before && inactivityDeadline < turnDeadline()) {
                sooner();
            }
        },
        extendPast: (instant) => {
            setSilence(Math.max(silentUntil(), instant + timeouts.inactivityMs));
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
                heldSpans.push({ from: heldSince, to: now });
                lastActivity = now;
                setSilence(Math.max(silentUntil(), now + timeouts.inactivityMs));
                sooner();
            };
        },
        remaining: (until = Number.POSITIVE_INFINITY) => (holds > 0 ? until : Math.min(silentUntil(), turnDeadline(), until)) - Date.now(),
        onSooner: (listener) => {
            // Wrapped, so the same function subscribed twice is two subscriptions, each with its own unsubscribe.
            const entry = (): void => listener();
            listeners.add(entry);
            return () => {
                listeners.delete(entry);
            };
        },
        capRemaining: () => (holds > 0 ? Number.POSITIVE_INFINITY : turnDeadline() - Date.now()),
        expiry: () => {
            const now = Date.now();
            const silent = `the last event came ${duration(now - lastActivity)} ago`;
            // A cap is not silence: a turn still sending events when its time ran out says so, and one that had also gone
            // quiet says for how long, so neither reads as the other.
            if (now >= turnDeadline()) {
                const quiet = now - lastActivity;
                // Said as how long the quiet lasted, never as when the turn ended: "cap after 1m 47s with nothing from
                // the loop" read as a turn that died at 1m 47s (2026-10-17).
                return quiet < CAP_STILL_ACTIVE_MS
                    ? `the turn reached its ${duration(timeouts.maxTurnMs)} ${CAP_WHILE_ACTIVE} (${silent})`
                    : `the turn reached its ${duration(timeouts.maxTurnMs)} cap, ${duration(now - startedAt)} in, the loop having sent nothing for the last ${duration(quiet)}`;
            }
            if (now >= silentUntil()) {
                const limit =
                    timeouts.local === true
                        ? `the ${duration(timeouts.inactivityMs)} a model server on your own hardware is given to answer (it may still have been reading the prompt)`
                        : `the ${duration(timeouts.inactivityMs)} silence limit`;
                const deaf = deafMs() < 1_000 ? `` : ` (${duration(deafMs())} of it this sandbox stood still, which is not counted)`;
                return `nothing arrived for ${duration(now - lastActivity)}${deaf}, past ${limit}, ${duration(now - startedAt)} into the turn`;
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

// The longest a timer can be set for (2^31 - 1 ms, about 24.8 days): one set longer fires at once. A wait past it is cut
// to it, and on firing finds its deadline still ahead and is set again, once in 24.8 days: a deadline, not a look.
const LONGEST_TIMER_MS = 2_147_483_647;

/**
 * Calls `due` once the clock's nearer deadline, or `until` (epoch ms) if that comes first, may have come: a timer set to
 * what remains now, or at once when the deadline comes back or moves sooner (onSooner: the last hold released). A held
 * clock with no `until` sets no timer at all, so a card open for hours wakes nothing until it is answered. `due` reads
 * the clock again, since activity may have moved the deadline later meanwhile, and calls this again to wait on: armed
 * once per deadline that activity moved, never on each touch, which would churn a timer per frame. Returns the cancel.
 */
export const whenDue = (
    clock: Pick<TurnWatchdog, "remaining" | "onSooner">,
    due: () => void,
    until?: number,
    options?: { readonly unref?: boolean },
): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
        clearTimeout(timer);
        unsubscribe();
    };
    const fire = (): void => {
        stop();
        due();
    };
    const unsubscribe = clock.onSooner(fire);
    const ms = clock.remaining(until);
    if (Number.isFinite(ms)) {
        timer = setTimeout(fire, Math.min(Math.max(0, ms), LONGEST_TIMER_MS));
        if (options?.unref === true) {
            timer.unref();
        }
    }
    return stop;
};

// A loop's idle wait: parked until something wakes it, a producer with something to take or the clock (whenDue). A wake
// with nothing parked is dropped, since the loop re-reads its queue before it parks again.
export interface IdleWait {
    readonly wake: () => void;
    readonly park: () => Promise<void>;
}

export const idleWait = (): IdleWait => {
    const idle = (): void => {};
    let resolveWake: () => void = idle;
    return {
        wake: () => resolveWake(),
        park: async () => {
            await new Promise<void>((resolve) => {
                resolveWake = resolve;
            });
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
            const until = source.until?.();
            if (source.clock.remaining(until) <= 0) {
                return EXPIRED;
            }
            // Each pass follows a producer's wake or the deadline (or a release) coming, never a look of its own.
            const stop = whenDue(source.clock, source.wait.wake, until);
            await source.wait.park();
            stop();
        }
    };
