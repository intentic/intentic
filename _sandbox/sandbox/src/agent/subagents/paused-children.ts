import type { Services } from "../../composition.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { ROSTER } from "../../conversations/actor/subagent-roster.js";
import { bookedRerunWords } from "../../conversations/land/child-lands.js";
import { onRerunGone } from "../run/turn/holds/rerun-gone.js";
import { CHILDREN, keepChild, settleChild } from "./child-records.js";
import { stoppedWords } from "@intentic/sandbox-contract/events/child-news";
import { taskLine } from "./child-spec.js";
import { noRerun } from "./child-words.js";
import { finalEndings } from "./final-endings.js";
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

// Ends the pause as failed and tells the parent, once the re-run is found gone.
const lapse = (services: Services, childId: string, parent: string, kid: ChildRecord, wall: string, pausedRun: string | undefined): void => {
    const lapsed = `${wall} ${noRerun(turnRunOf(services.conversations, childId)?.id !== pausedRun)}`;
    // A pause is a wall the sandbox re-runs past (a spent allowance, an outage): its lapse is still that wall's.
    settleChild(services.conversations, childId, { status: "failed", report: kid.report ?? "", error: lapsed, capacity: true });
    keepChild(services, childId);
    void finalEndings(services)(parent, { child: childId, words: stoppedWords({ child: childId, title: taskLine(kid.spec) }, lapsed), of: kid.startedAt });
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
    onRerunGone(services.conversations, childId, current, () => lapse(services, childId, parent, kid, wall, pausedRun));
};

/**
 * A paused child whose re-run is due and which the fan-out budget keeps back (fan-out-budget.ts claimChildResume): its row
 * says what it waits for, no longer the hour it was booked for, which has passed.
 */
export const rerunWaitsForRoom = (services: Pick<Services, "conversations">, childId: string): void => {
    const row = services.conversations.holdings(ROSTER).get(childId);
    if (row?.status !== "paused") {
        return;
    }
    const error = [row.wall, bookedRerunWords({ room: true }, childId)].filter(Boolean).join(" ");
    noteSpawnedChild(services.conversations, childId, { status: "paused", summary: `Paused, not finished. ${error}`, error });
};
