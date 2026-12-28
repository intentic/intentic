import { type AgentProvider, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { breakArmed, retryLadderDelay, type TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { OUTAGE_MAX_ATTEMPTS, providerOutage } from "../../../usage/serviceability/provider-health.js";
import type { HeldRecord } from "../conversation-state.js";

/* WHEN A TURN HELD BEHIND AN OUTAGE OR A DEAD RUNTIME GOES AGAIN BY ITSELF: ONE RULE, as limit-booking.ts is for a spent
   allowance. The resume pass fires by it (turn-resume.ts RUNGS) and the card's `next` is derived from it, so the card says
   the instant the pass goes at. Until 2026-12-23 only the live failure frame named that instant, so a window that did not
   watch the turn fail had nothing to count to, and one that did kept its own copy of it. */

/** The provider whose breaker gates a held turn: the one that served it, so a Claude outage never holds a Codex turn. */
export const heldProvider = (held: Pick<HeldRecord, "input">): AgentProvider => withRuntimeDefaults(held.input).agent;

/** When the rung after `tries` fires, measured from when the turn was held; undefined once the ladder is spent. */
export const stopRungAt = (recordedAt: number, tries: number): number | undefined => {
    const delay = retryLadderDelay(tries);
    return delay === undefined ? undefined : recordedAt + delay;
};

/** Whether a stopped hold climbs the ladder at all: not one only a press sends, nor a memory kill, which goes by room. */
export const climbsLadder = (held: HeldRecord): boolean => held.reason === "stopped" && held.pressOnly !== true && held.memoryKill === undefined;

/** When the provider is asked again for an outage's hold: its breaker's window, at once where it has answered since. One
 *  held for the internet connection waits on no breaker: it goes when that is back, which no clock can name, so from when it was held. */
export const outageRetryAt = (held: HeldRecord): number | undefined => {
    if (held.offline === true) {
        return held.recordedAt;
    }
    const outage = providerOutage(heldProvider(held));
    if (outage === undefined) {
        return held.recordedAt;
    }
    return outage.attempt < OUTAGE_MAX_ATTEMPTS ? outage.retryAt : undefined;
};

/** The instant (ms, possibly past: the next pass) an unfired outage or stopped hold goes under the conversation's answers. */
export const retryBooking = (
    held: HeldRecord | undefined,
    answers: { readonly outage: TurnBreakPolicy; readonly stopped: TurnBreakPolicy },
): number | undefined => {
    if (held === undefined || held.fired) {
        return undefined;
    }
    if (held.reason === "outage") {
        return breakArmed(answers.outage) ? outageRetryAt(held) : undefined;
    }
    return climbsLadder(held) && breakArmed(answers.stopped) ? stopRungAt(held.recordedAt, held.tries) : undefined;
};
