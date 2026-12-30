import { within } from "@intentic/base/async";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import type { WorkPlace } from "../../../workload/resource-budget.js";
import type { ChildRecord, ChildSpawnSpec, DrivenTurn } from "../children.js";
import { spentAsked } from "../child-listing.js";
import { runsAs } from "../child-spec.js";
import { CHILDREN } from "../child-records.js";
import { type BudgetHeld, recheckStart } from "../fan-out-budget.js";
import { admitChildRoom, type FirstRoom } from "./child-room.js";
import { BEHIND_MAX_MS, NOT_STARTED } from "../child-words.js";
import { noteSpawnedChild } from "../subagents.js";

// How one child turn gets under way once its parent's seat is taken (children.ts runChildTurn): room on the box first
// (child-room.ts), the records asked again after a long wait, and the turn started once no other turn holds its
// conversation, waiting that turn out where one does.

// What the roster row says while a follow-up waits behind a turn somebody else started on the child.
const BEHIND_SUMMARY = "Waiting for the turn already running on it to end; your message runs right after.";
// How many times a follow-up waits out another turn before it gives up: a turn that ends can be followed at once by
// what waited in the conversation's own queue.
const BEHIND_TRIES = 3;

export type StartedChildTurn = Exclude<ReturnType<Services["turns"]["run"]>, string>;

// Starts the child's turn at once, so it is followed from its first frame, and journalled, so it survives a container
// recreate the way every turn the daemon starts does: its parent keeps waiting on it across one, and at the next boot it
// resumes and its report still reaches that parent (child-report.ts reads the parent off the registry).
// It goes on in the session its conversation continues once one was opened where it runs; a start or a move opens a fresh
// one, seeded from the record.
const startChildTurn = (services: Services, kid: ChildRecord, sent: ConversationTurn): ReturnType<Services["turns"]["run"]> =>
    services.turns.run(sent, { journalled: true, continuing: kid.opened });

// Waits out what holds the child's conversation, once: whether it let go in time. Heard from the conversation, since a
// person's rewind holds it with no run to wait for.
const outlast = async (services: Services, childId: string, turn: DrivenTurn): Promise<boolean> => {
    const free = Promise.withResolvers<true>();
    const unhear = services.conversations.observe((id, _event, _before, after) => {
        if (id === childId && after.phase.kind === "idle") {
            free.resolve(true);
        }
    });
    turn.waits = "turn";
    noteSpawnedChild(services.conversations, childId, { status: "pending", summary: BEHIND_SUMMARY, waits: { on: "turn" } });
    const ended = await within(free.promise, BEHIND_MAX_MS, false, { unref: true });
    unhear();
    turn.waits = undefined;
    return ended;
};

// Another turn can hold the child's conversation when this one's comes: a person writing in its own chat, the land
// conflict the owner sent it, a turn resumed after an allowance refused it. The parent's words wait for that turn to end
// rather than being dropped.
// The room admitted for the turn is held only briefly (resource-budget.ts), so a turn that waited behind another one asks
// for room again before it starts: otherwise the door judges it afresh with its run already held, and the child reads as
// working with nothing running for as long as that second wait lasts.
const startWhenFree = async (
    services: Services,
    kid: ChildRecord,
    turn: DrivenTurn,
    sent: ConversationTurn,
    readmit: () => Promise<string | undefined>,
): Promise<{ readonly started: StartedChildTurn } | { readonly refused: string }> => {
    const childId = sent.conversationId;
    let run = startChildTurn(services, kid, sent);
    let tries = 0;
    for (; run === "busy" && tries < BEHIND_TRIES; tries += 1) {
        if (!(await outlast(services, childId, turn))) {
            return { refused: NOT_STARTED.stuck };
        }
        const short = await readmit();
        if (short !== undefined) {
            return { refused: short };
        }
        if (turn.cancelled) {
            return { refused: NOT_STARTED.cancelled };
        }
        run = startChildTurn(services, kid, sent);
    }
    if (run === "busy" || run === "archived") {
        return { refused: NOT_STARTED[run] };
    }
    if (tries > 0) {
        noteSpawnedChild(services.conversations, childId, { status: "running", summary: "" });
    }
    return { started: run };
};

// How long a wait for memory may run before the records are asked again whether the child's model is still askable.
const STALE_ADMISSION_MS = 30_000;

// Cancelled while it waited, or its record gone with a parent disposed meanwhile, which starting it would bring back.
const cancelled = (services: Services, childId: string, kid: ChildRecord, turn: DrivenTurn): boolean =>
    turn.cancelled || services.conversations.holdings(CHILDREN).get(childId) !== kid;

/** A start that can go back to its lane: what it was asked to run on, without the account the budget placed it on, and
 *  the way back. */
export interface QueuedStart {
    readonly spec: ChildSpawnSpec;
    readonly hold: (hold: BudgetHeld) => void;
}

// A queued start is placed afresh, on another account where the one it had ran out meanwhile, or returns to its lane. A
// follow-up already belongs to a conversation and can only report a refusal to its parent. In both cases the allowance
// may have changed during the wait.
const afterMemoryWait = async (
    services: Services,
    kid: ChildRecord,
    turn: DrivenTurn,
    sent: ConversationTurn,
    queued: QueuedStart | undefined,
): Promise<{ sent: ConversationTurn } | { refused: string } | "held"> => {
    const childId = sent.conversationId;
    if (queued === undefined) {
        const spent = await spentAsked(services, runsAs(services.agents, childId, kid));
        return spent === undefined ? { sent } : { refused: `Not started after waiting for memory, and nothing spent on it: ${spent}` };
    }
    const gate = await recheckStart(services, childId, queued.spec);
    if ("refused" in gate) {
        return gate;
    }
    if (cancelled(services, childId, kid, turn)) {
        return { refused: NOT_STARTED.cancelled };
    }
    if ("held" in gate) {
        services.resources.release(childId);
        queued.hold(gate);
        return "held";
    }
    // Placed on none (nothing measured it, or its pool is routed), it stays where it was.
    const account = opt("account", gate.spec.account);
    kid.spec = { ...kid.spec, ...account };
    return { sent: { ...sent, ...account } };
};

// Admits one child turn to the box and starts it once its conversation is free, or says on the turn why it did not;
// `onFirst` hears the room's first verdict (child-room.ts).
export const admitAndStart = async (
    services: Services,
    kid: ChildRecord,
    turn: DrivenTurn,
    sent: ConversationTurn,
    where: WorkPlace,
    onFirst: (first: FirstRoom) => void,
    queued?: QueuedStart,
): Promise<StartedChildTurn | "held" | undefined> => {
    const childId = sent.conversationId;
    const room = await admitChildRoom(services, childId, turn, where, onFirst);
    if ("refused" in room) {
        turn.failure = room.refused;
        turn.ceiling = room.ceiling;
        return undefined;
    }
    if (cancelled(services, childId, kid, turn)) {
        turn.failure = NOT_STARTED.cancelled;
        return undefined;
    }
    const opening = room.waitedMs >= STALE_ADMISSION_MS ? await afterMemoryWait(services, kid, turn, sent, queued) : { sent };
    if (opening === "held") {
        return "held";
    }
    if ("refused" in opening) {
        turn.failure = opening.refused;
        return undefined;
    }
    kid.oomKillsAtStart = (await services.resources.snapshot(0)).reading.oomKills;
    // The parent's agent asked for it, never a person.
    const start = await startWhenFree(services, kid, turn, opening.sent, async () => {
        const next = await admitChildRoom(services, childId, turn, where);
        return "refused" in next ? next.refused : undefined;
    });
    if ("refused" in start) {
        turn.failure = start.refused;
        return undefined;
    }
    return start.started;
};
