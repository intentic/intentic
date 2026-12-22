import type { Services } from "../../composition.js";
import { sayToParent } from "../../conversations/land/child-lands.js";
import { liveRunOf, turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import type { ConversationEvent } from "../../conversations/actor/conversation-decide.js";
import { ROSTER } from "../../conversations/actor/subagent-roster.js";
import { CHILDREN, keepChild, settleChild } from "./child-records.js";
import { stoppedWords } from "@intentic/sandbox-contract/events/child-news";
import { taskLine } from "./child-spec.js";
import { noRerun } from "./child-words.js";
import type { ChildRecord } from "./children.js";
import { noteSpawnedChild } from "./subagents.js";

// A paused child: one whose turn ended on a wall the sandbox re-runs it past by itself (a spent allowance, a turn that
// stopped short). Its parent was told not to send the task again because the re-run is coming, so the pause ends as
// failed, said to the parent, once the re-run is found gone. The re-run is the child's conversation's own held turn; that
// its parent waits on it is the child's roster row reading `paused`, and only that: the row ends the pause by moving on,
// whatever moved it (its re-run starting, a message from its parent, a cancel, the re-run lapsing). It is kept on the
// child's file, so a restart brings it back with the child, and the boot puts it back on this same watch while its re-run
// is still booked (child-restore.ts). 2026-10-20: a second ledger of pauses, settled by its own boot pass, told parents
// "a restart drops that booking" after held turns had become durable, while the child's own restore was waiting for that
// very booking, and nothing watched the restored pause.

/**
 * The re-run a renewed sign-in brings, where the child's turn failed on a refused credential the sandbox re-mints and
 * re-runs by itself (an `auth` hold, fired or about to): a pause like any booked re-run, though the failure frame its
 * pump read named none. 2026-11-24, shinobi-society: each renewal told an orchestrator its slice had failed, and a second
 * later that it was working again; a sibling waiting after it was said to wait for the parent. Undefined otherwise.
 */
export const signInRerunOf = (actors: Pick<Services["conversations"], "state">, childId: string): { readonly at?: number } | undefined =>
    actors.state(childId)?.resume.held?.reason === "auth" ? {} : undefined;

// The actor's events after which the booked re-run may be gone for good: the hold dropped (a cancel, an outage's or a
// re-mint's give-up), given up with words on the card, or a ladder that stood down. Each used to be noticed by a look
// every 15 seconds, 30 to 45 seconds later (2026-10-20).
const RERUN_GONE: ReadonlySet<ConversationEvent["kind"]> = new Set(["resume-dropped", "resume-abandoned", "ladder-spent"]);

// When such an event is followed by two looks: an outage's re-run drops its hold a moment before it starts the turn
// (turn-resume.ts), so one look could land in that moment. Both must find the re-run gone.
const GONE_LOOKS_MS = [1_000, 5_000] as const;

// The two looks after the pause begins (its hold may be booked just after the turn that paused it ended), and after any
// other event of the child's that leaves it with no run and no hold to fire (a hold fired whose run has not started yet):
// as far apart as the two misses of the 15-second look that watched every pause until 2026-12-07, which now waits on
// those events instead of looking while nothing happens.
const SETTLE_LOOKS_MS = [15_000, 30_000] as const;

/**
 * The wall a paused child's turn stopped at, in the provider's words; undefined for a child that is not paused. One whose
 * row went with its parent's dispose is read off its own conversation, which still holds the re-run nobody waits on now.
 */
export const pausedOn = (actors: Pick<Services["conversations"], "holdings" | "state">, childId: string): string | undefined => {
    const row = actors.holdings(ROSTER).get(childId);
    if (row !== undefined) {
        return row.status === "paused" ? (row.wall ?? "") : undefined;
    }
    const held = actors.state(childId)?.resume.held;
    return held !== undefined && !held.fired && held.input.speaker?.kind !== "person" ? "" : undefined;
};

// Whether the re-run a paused child waits for is gone right now: no run of its own, and no hold still to fire.
const rerunGone = (services: Services, childId: string): boolean => {
    const held = services.conversations.state(childId)?.resume.held;
    return liveRunOf(services.conversations, childId) === undefined && (held === undefined || held.fired);
};

// Ends the pause as failed and tells the parent, once the re-run is found gone.
const lapse = (services: Services, childId: string, parent: string, kid: ChildRecord, wall: string, pausedRun: string | undefined): void => {
    const lapsed = `${wall} ${noRerun(turnRunOf(services.conversations, childId)?.id !== pausedRun)}`;
    // A pause is a wall the sandbox re-runs past (a spent allowance, an outage): its lapse is still that wall's.
    settleChild(services.conversations, childId, { status: "failed", report: kid.report ?? "", error: lapsed, capacity: true });
    keepChild(services, childId);
    void sayToParent(services, parent, stoppedWords({ child: childId, title: taskLine(kid.spec) }, lapsed));
};

// A turn that ended on a wall the sandbox re-runs it past by itself is paused, not finished: its row stays live so its
// parent's wait keeps covering it, says when the re-run comes and how to stop it, and ends as failed if it never does.
// The same watch takes a pause a restart brought back with its child, while its booked re-run came back too.
export const pauseChild = (services: Services, childId: string, parent: string, kid: ChildRecord, wall: string, error: string): void => {
    const roster = services.conversations.holdings(ROSTER);
    noteSpawnedChild(services.conversations, childId, { status: "paused", summary: `Paused, not finished. ${error}`, error, wall });
    keepChild(services, childId);
    const row = roster.get(childId);
    const pausedRun = turnRunOf(services.conversations, childId)?.id;
    // Still this pause: the turn that moves the child on opens a row of its own (openSpawnedChild), and any other end
    // settles this one. The row and the record go with a dispose (the child's own conversation's, or its parent's): then
    // nobody is left to tell.
    const current = (): boolean => row?.status === "paused" && roster.get(childId) === row && services.conversations.holdings(CHILDREN).get(childId) === kid;
    const after = (ms: number, then: () => void): void => void setTimeout(then, ms).unref();
    // Two looks that both find the re-run gone end the pause. A slow pair already waiting decides the same question
    // another slow one would, so the child's events arm one at a time.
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
            if (!watched() || !rerunGone(services, childId)) {
                settled();
                return;
            }
            after(second - first, () => {
                settled();
                if (watched() && rerunGone(services, childId)) {
                    unhear();
                    lapse(services, childId, parent, kid, wall, pausedRun);
                }
            });
        });
    };
    const unhear = services.conversations.observe((id, event) => {
        if (id !== childId || !watched()) {
            return;
        }
        if (RERUN_GONE.has(event.kind)) {
            confirm(GONE_LOOKS_MS, false);
        } else if (rerunGone(services, childId)) {
            confirm(SETTLE_LOOKS_MS, true);
        }
    });
    // The watch ends itself at the first thing it hears, or looks at, once the pause is over.
    const watched = (): boolean => {
        const still = current();
        if (!still) {
            unhear();
        }
        return still;
    };
    confirm(SETTLE_LOOKS_MS, true);
};
