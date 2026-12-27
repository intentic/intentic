import type { Services } from "../../../../composition.js";
import { continueBooked, waitingOf } from "../../../../conversations/actor/conversation-queue.js";
import { roomRefused } from "../../../../conversations/actor/next/conversation-next.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";
import { breakArmed } from "@intentic/sandbox-contract/schemas/turn-break";
import type { DueAt } from "../../../../workload/nudged-pass.js";
import { breakPolicyFor } from "../break-policy.js";
import { rebookedForReopen, spentUntil } from "./allowance-gate.js";
import { carryingOn } from "../../../../conversations/actor/conversation-holdings.js";
import { noteMemoryRerun, waitsForRoom } from "./memory-kill.js";

// What a low-memory refusal left waiting: a person's words, held in the conversation's queue (turn-admission.ts,
// handBack), or a turn the sandbox kept whole at the door (`door`), and since when. A turn memory killed while it ran
// (`killed`, memory-kill.ts) waits for the same room, on its own answer: it ran, so it is no refusal.
export type RoomHold =
    | { readonly conversationId: string; readonly since: number; readonly kind: "queue" }
    | { readonly conversationId: string; readonly since: number; readonly kind: "door" | "killed"; readonly held: HeldRecord };

// Every low-memory hold, longest waiting first, one per conversation.
export const roomHolds = (services: Pick<Services, "agents" | "conversations">): readonly RoomHold[] => {
    const queues = services.conversations.refused().map(({ conversationId, since }): RoomHold => ({ conversationId, since, kind: "queue" }));
    const stranded = services.conversations.stranded();
    const doors = stranded.flatMap(({ conversationId, record }): RoomHold[] =>
        record.reason === "door" && !record.fired ? [{ conversationId, since: record.recordedAt, kind: "door", held: record }] : [],
    );
    const killed = stranded.flatMap(({ conversationId, record }): RoomHold[] =>
        waitsForRoom(record) ? [{ conversationId, since: record.recordedAt, kind: "killed", held: record }] : [],
    );
    // Turned away for room, by the rule the card's `next` reads too (conversation-next.ts); a kill needs no such ending.
    const refused = [...queues, ...doors].filter((hold) => roomRefused(services.agents.entry(hold.conversationId)?.ending));
    const held = [...refused, ...killed].sort((a, b) => a.since - b.since);
    return held.filter((hold, index) => held.findIndex((other) => other.conversationId === hold.conversationId) === index);
};

// Whether a low-memory hold also waits on a spent allowance (allowance-gate.ts): its words, booked for the reopen here
// and now; a turn the sandbox kept, left held for a pass after the reopen.
const waitsOnAllowance = async (services: Services, hold: RoomHold, now: number): Promise<boolean> =>
    hold.kind === "queue"
        ? rebookedForReopen(services, hold.conversationId, waitingOf(services.conversations.queued(hold.conversationId)).map((item) => item.id), now)
        : (await spentUntil(services, { ...hold.held.input, account: hold.held.onto?.account ?? hold.held.input.account }, now)) !== undefined;

// How long memory must stay free before a hold waiting for room lets anything go: one good reading between two short ones
// is not memory calming down, and a turn let go into it is refused again, with a second notice in its chat.
export const ROOM_SETTLE_MS = 30_000;

// How often a hold waiting for room looks at memory while it is still short: nothing announces memory freeing up but a
// turn ending (which nudges the pass), so this keeps the pass's old beat for the rest (2026-10-20).
const ROOM_LOOK_MS = 5_000;

/* A TURN NOBODY WAITS ON IS ADMITTED BEFORE IT IS LET GO (2026-12-25). It needs more room than a person's: a person's turn
   beside its own cost, and what the agents running here may still grow into (resource-budget.ts). Memory free enough for a
   person says none of that, so one let go on it waited ten more minutes at the door and was turned away again, a notice in
   its chat each time round. Asked here instead, the admission is kept for the door (`forTurn`), and one with no room yet
   stays held, saying so on its card, while the next hold is looked at. */
const roomForIt = async (services: Pick<Services, "resources">, hold: RoomHold): Promise<boolean> =>
    hold.kind === "queue" ||
    hold.held.input.unattended !== true ||
    (await services.resources.admit({ workload: "agentRuntime", attended: false, owner: hold.conversationId, forTurn: true })).verdict === "run";

// Whether a hold may go by itself now: the conversation's answer to its wall is to send it, no spent allowance holds it too,
// and no person booked the killed turn for a time of their own (conversation-queue.ts continueBooked).
const goesByItself = async (services: Services, hold: RoomHold, now: number): Promise<boolean> =>
    !(hold.kind === "killed" && continueBooked(services.conversations.queued(hold.conversationId))) && breakArmed(await breakPolicyFor(services, hold.conversationId, hold.kind === "killed" ? "memoryKill" : "memory")) && !(await waitsOnAllowance(services, hold, now));

// Lets one low-memory hold go, once memory has stayed free for ROOM_SETTLE_MS, and only where the conversation's answer to
// the memory wall (for a turn memory killed, to a memory kill) is to send it then. One a pass, longest waiting first: the next is judged on a reading that counts the
// room the first one took (resource-budget.ts reservations), where letting them all go into one good reading would have
// every one of them refused again at once. Its words go out as the ordinary turn they would have been; the sandbox's
// kept turn runs as itself, as its press would run it.
// `sendKept` sends a turn the sandbox kept whole at the door, as the pass's own dispatch does.
export const releaseRoomHolds = async (services: Services, now: number, due: DueAt, sendKept: (held: HeldRecord) => Promise<void>): Promise<void> => {
    const holds = roomHolds(services);
    if (holds.length === 0) {
        return;
    }
    let next: RoomHold | undefined;
    let settled = false;
    let short = false;
    for (const hold of holds) {
        // Its own run still unwinding, or a rewind: nothing could start there yet, and the end of either wakes the pass.
        // Room is not all it may wait for: on a spent account it waits for the reopen too, and the next hold gets the room.
        if (services.conversations.state(hold.conversationId)?.phase.kind !== "idle" || !(await goesByItself(services, hold, now))) {
            continue;
        }
        if (!settled) {
            const since = await services.resources.roomSince();
            // The settle window's end is a known instant; memory still short has none, so it is looked at again on the beat.
            if (since === undefined || now - since < ROOM_SETTLE_MS) {
                due(since === undefined ? now + ROOM_LOOK_MS : since + ROOM_SETTLE_MS);
                return;
            }
            settled = true;
        }
        if (await roomForIt(services, hold)) {
            next = hold;
            break;
        }
        short = true;
    }
    // Room for a person's turn and not for one of these is no event either, so it is looked for on the same beat.
    if (short) {
        due(now + ROOM_LOOK_MS);
    }
    if (next === undefined) {
        return;
    }
    const { conversationId } = next;
    if (next.kind === "killed") {
        // Counted before it goes, so a re-run killed again before it says a word is still one the cap counts.
        noteMemoryRerun(services.conversations, conversationId, next.held);
        services.logger.info(
            { conversationId, waitedMs: now - next.since, rerun: (next.held.memoryKill?.reruns ?? 0) + 1, restart: next.held.memoryKill?.restart === true },
            "resume pass: memory freed up, a turn memory killed goes again",
        );
        await sendKept(next.held);
        return;
    }
    services.logger.info({ conversationId, kind: next.kind, waitedMs: now - next.since }, "resume pass: memory freed up, a held message goes out");
    if (next.kind === "door") {
        await sendKept(next.held);
        return;
    }
    const ids = waitingOf(services.conversations.queued(conversationId)).map((item) => item.id);
    // Releasing ends the hold the card stated (`next`), so the words are a turn on its way until it begins.
    await carryingOn(services.conversations, conversationId, "room", async () => {
        services.conversations.send(conversationId, { kind: "queue-released", ids }, now);
        await services.turns.drain(conversationId);
    });
};
