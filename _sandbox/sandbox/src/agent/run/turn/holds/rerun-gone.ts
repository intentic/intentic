import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import type { ConversationEvent } from "../../../../conversations/actor/conversation-decide.js";
import { liveRunOf } from "../../../../conversations/actor/conversation-holdings.js";

// When the re-run a stopped turn waits for is gone for good, for whoever waits on it with the turn: the parent of a paused
// subagent (agent/subagents/paused-children.ts), a loop whose round it was (loops/loop-round.ts).

// The actor's events after which the booked re-run may be gone for good: the hold dropped (a cancel, an outage's or a
// re-mint's give-up), given up with words on the card, or a ladder that stood down. Each used to be noticed by a look
// every 15 seconds, 30 to 45 seconds later (2026-10-20).
const RERUN_GONE: ReadonlySet<ConversationEvent["kind"]> = new Set(["resume-dropped", "resume-abandoned", "ladder-spent"]);

// When such an event is followed by two looks: an outage's re-run drops its hold a moment before it starts the turn
// (turn-resume.ts), so one look could land in that moment. Both must find the re-run gone.
const GONE_LOOKS_MS = [1_000, 5_000] as const;

// The two looks after the wait begins (its hold may be booked just after the turn that stopped ended), and after any
// other event of the conversation's that leaves it with no run and no hold to fire (a hold fired whose run has not
// started yet): as far apart as the two misses of the 15-second look that watched every pause until 2026-12-07, which now
// waits on those events instead of looking while nothing happens.
const SETTLE_LOOKS_MS = [15_000, 30_000] as const;

type Watched = Pick<ConversationActors, "holdings" | "observe" | "state">;

// Whether it is gone right now: no run of the conversation's own, and no hold still to fire.
const rerunGone = (actors: Watched, conversationId: string): boolean => {
    const held = actors.state(conversationId)?.resume.held;
    return liveRunOf(actors, conversationId) === undefined && (held === undefined || held.fired);
};

/**
 * Calls `gone` once, when the re-run this conversation's stopped turn waits for is found gone. `waiting` says whether
 * anybody still waits on it: the watch ends itself at the first thing it hears, or looks at, once nobody does.
 */
export const onRerunGone = (actors: Watched, conversationId: string, waiting: () => boolean, gone: () => void): void => {
    const after = (ms: number, then: () => void): void => void setTimeout(then, ms).unref();
    // Two looks that both find the re-run gone end the wait. A slow pair already waiting decides the same question
    // another slow one would, so the conversation's events arm one at a time.
    let settling = false;
    const confirm = ([first, second]: readonly [number, number], slow: boolean): void => {
        if (slow && settling) {
            return;
        }
        const settled = (): void => {
            if (slow) {
                settling = false;
            }
        };
        settling ||= slow;
        after(first, () => {
            if (!watched() || !rerunGone(actors, conversationId)) {
                settled();
                return;
            }
            after(second - first, () => {
                settled();
                if (watched() && rerunGone(actors, conversationId)) {
                    unhear();
                    gone();
                }
            });
        });
    };
    const unhear = actors.observe((id, event) => {
        if (id !== conversationId || !watched()) {
            return;
        }
        if (RERUN_GONE.has(event.kind)) {
            confirm(GONE_LOOKS_MS, false);
        } else if (rerunGone(actors, conversationId)) {
            confirm(SETTLE_LOOKS_MS, true);
        }
    });
    const watched = (): boolean => {
        const still = waiting();
        if (!still) {
            unhear();
        }
        return still;
    };
    confirm(SETTLE_LOOKS_MS, true);
};
