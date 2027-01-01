import type { Services } from "../../../../composition.js";
import type { ConversationEvent } from "../../../../conversations/actor/conversation-decide.js";
import type { ConversationState } from "../../../../conversations/actor/conversation-state.js";
import { onOwnLinkUp } from "../../../../system/listeners/own-link.js";
import { onAccountReopened } from "../../../../usage/serviceability/state-log.js";
import type { TurnResumeScheduler } from "../turn-resume.js";

/* WHAT WAKES THE RESUME PASS. It used to walk every held turn every five seconds, and nothing called it sooner, so
   whatever an event had just made due waited out the beat: an overflow's own remedy, a re-minted sign-in, a booked send,
   a spent allowance whose reopen a reading had just shown (2026-10-20). Each event below may have made a hold due, or
   changed the answer it is judged by, and nudges the pass; the instants it already knows arm its own timer
   (createTurnResumeScheduler), and its backstop catches anything an event missed. */

// Whether an event applied to a conversation may have given the pass something to do there: a hold recorded or changed
// (a new record; one the pass fired, dropped or read is not, so its own acts do not wake it again), words queued or
// re-timed while the queue holds any, a land let go, which a send booked after that conversation's work waits for, or a
// rewind over, which a hold due meanwhile waited out.
export const wakesResumePass = (event: ConversationEvent, before: ConversationState, after: ConversationState): boolean => {
    const held = after.resume.held;
    if (held !== before.resume.held && held !== undefined && !held.fired && event.kind !== "held-read") {
        return true;
    }
    if (after.queue !== before.queue && after.queue.items.length > 0) {
        return true;
    }
    return event.kind === "land-released" || event.kind === "rewind-released";
};

/* ITS BACKSTOP BEATS ONLY WHILE SOMETHING IS HELD (2026-12-07). What the 30-second backstop catches is a held thing's
   later move that nothing below announced. A hold itself is never missed: everything the pass walks (a held turn, a
   booked send, words a refusal handed back) is put there by a conversation event, which wakesResumePass nudges for. So
   with nothing held there is nothing for the backstop to catch, and an idle sandbox beat 120 times an hour for it; now
   it beats only while the last pass left something held, and the event that records the next hold brings it back. */
export const holdsAnything = (conversations: Pick<Services["conversations"], "stranded" | "booked" | "refused">): boolean =>
    conversations.stranded().length > 0 || conversations.booked().length > 0 || conversations.refused().length > 0;

/** Wires every event that may make a held turn due to a nudge of the pass; answers the unsubscribe of them all. */
export const nudgeResumesOn = (
    services: Pick<Services, "conversations" | "events" | "sandboxSettings" | "headroom" | "privacyShield">,
    scheduler: Pick<TurnResumeScheduler, "nudge">,
): (() => void) => {
    const nudge = (): void => scheduler.nudge();
    const unsubscribes = [
        services.conversations.observe((_id, event, before, after) => {
            if (wakesResumePass(event, before, after)) {
                nudge();
            }
        }),
        // A turn ending unwinds the one a give-up waited on, frees memory a room hold waits for, and may land work.
        services.events.subscribe("run.settled", nudge),
        services.events.subscribe("workspace", nudge),
        // A conversation's or the sandbox's answer to a wall decides whether its hold fires at all.
        services.sandboxSettings.onSet(nudge),
        // A provider trusted, or the shield turned off, lets go what it had turned away (privacy-holds.ts).
        services.privacyShield.onPolicySet(nudge),
        // An account back to ready is a reopen the holds on it wait for, and may serve a held turn's model before the
        // instant it was refused with, or take a booked move whose account is spent (held-verdict.ts, 2026-11-08).
        onAccountReopened(nudge),
        // A new usage reading may name the reopen a hold refused with no instant was waiting to learn, or show room for a
        // held turn's model on the provider it read. Each pass reads every hold's records afresh, so neither asks more of
        // the pass than to run: until 2026-11-19 each also cleared the minute that paced its provider's holds' re-reads.
        services.headroom.onChange(nudge),
        // The link to the edge back up is the internet back, for the turns held for it (turn-resume.ts runOfflineHold).
        onOwnLinkUp(nudge),
    ];
    return () => {
        for (const unsubscribe of unsubscribes) {
            unsubscribe();
        }
    };
};
