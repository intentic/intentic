import { randomUUID } from "node:crypto";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type MessageReceipt, profileOf } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import type { QueuedItem } from "../../../conversations/actor/conversation-queue.js";
import { conversationProfile } from "../../../conversations/registry/agents-store.js";
import { opt } from "../../../opt.js";
import type { ContinueAsk, ContinueBooked, TurnInput } from "../../../seams/turn-starter.js";
import { bookingOfAsk, unbookable } from "./booking-ask.js";
import { carryOnTurn } from "./turn-resume.js";
import { checkBookedPower } from "../../../hosts/power/host-power.js";

/* A CONTINUE CAN WAIT IN THE QUEUE, AS A CONTINUE. "Continue at 05:00", pressed on a turn a spent allowance stopped, used
   to book the word "Continue" as the person's message (the queue held only words, and a Continue could only start now):
   it stood in the transcript as words nobody wrote, and when it went its turn superseded the turn the sandbox was holding
   instead of re-running it, so the request was never re-run with its own note (2026-10-17). Now the queue holds a
   continuation: no words, drawn as scheduled in every window with its own Change, Send now and take-back, and when it
   goes it is the very Continue a press makes now (carryOnTurn): the held turn runs again as it was, or, with nothing
   held, the agent is told to continue in its own session. A turn that starts first makes it moot, and it is dropped
   (conversation-queue.ts, superseded). */

/* A SCHEDULED CONTINUE SAYS IT WAS ONE (2026-11-09). Three Continues booked two days earlier went out at a boot, failed
   within seconds, and stood in Attention stamped "now" with a failure and nothing else: read beside a restart, they
   looked like turns the restart had cut. A continuation that waited in the queue now leaves a row on the turn it
   starts saying it was scheduled, and how long ago, so whatever follows (a failure, a hold, the work) has its cause
   above it. One sent the moment it was pressed says nothing: the person is looking at their own press. */
const SCHEDULED_AFTER_MS = 60_000;

const waitedLabel = (ms: number): string => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    const hours = Math.floor(minutes / 60);
    if (hours === 0) {
        return `${minutes}m`;
    }
    return hours < 48 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
};

/** The row a scheduled Continue leaves on the turn it starts; undefined for one that went as it was pressed. */
export const scheduledContinueRow = (waitedMs: number): TranscriptRow | undefined => {
    if (waitedMs < SCHEDULED_AFTER_MS) {
        return undefined;
    }
    const waited = waitedLabel(waitedMs);
    return {
        role: "notice",
        text: `A Continue scheduled ${waited} ago went out by itself.`,
        noticeCode: noticeCode({ code: "scheduledContinue", params: { waited } }),
    };
};

// The turn a queued continuation makes, attributed to whoever booked it, on the routing it was booked with.
const continuationTurn = (item: Omit<QueuedItem, "revision">): TurnInput & { readonly conversationId: string } => ({
    ...item.turn,
    ...opt("speaker", item.speaker),
    ...opt("actor", item.actor),
});

/**
 * A queued continuation's turn, started now: the Continue a person pressed for this moment. A person's say-so reopens an
 * archived conversation, as their words would. Taken from the queue once the turn has started; a conversation that would
 * not take it now (a sign-in being renewed, a turn already running) keeps it waiting. A door refusal leaves the turn the
 * sandbox's to keep, as a Continue pressed now does, never back in the queue. Undefined when it could not go.
 */
export const continueQueued = async (
    services: Services,
    item: Omit<QueuedItem, "revision">,
): Promise<ReadonlyMap<string, MessageReceipt> | undefined> => {
    const { conversationId } = item.turn;
    if (services.conversations.archived(conversationId)) {
        await services.agents.clearArchived([conversationId]);
    }
    const started = await carryOnTurn(services, continuationTurn(item), {}, undefined, { items: [item] });
    if (started === undefined) {
        return undefined;
    }
    services.conversations.send(conversationId, { kind: "queue-taken", ids: [item.id] });
    const waitedMs = Date.now() - item.queuedAt;
    const scheduled = scheduledContinueRow(waitedMs);
    const live = liveRunOf(services.conversations, conversationId);
    if (scheduled !== undefined && live?.id === started.id) {
        live.note(scheduled);
    }
    services.logger.info({ conversationId, run: started.id, waitedMs }, "admission: a booked continuation went out");
    return new Map([[item.id, { delivered: "started", run: started.id }]]);
};

// The continuation as the queue keeps it: no words, the conversation's routing as it stands (or the one the press named),
// attributed to whoever booked it.
const continuationItem = (services: Services, ask: ContinueAsk, id: string): Omit<QueuedItem, "revision"> | undefined => {
    const entry = services.agents.entry(ask.conversationId);
    if (entry === undefined) {
        return undefined;
    }
    const profile = conversationProfile(entry);
    const { routing } = ask;
    const turn = {
        ...profile,
        ...profileOf({ agent: routing?.agent ?? profile.agent, harness: routing?.harness ?? profile.harness }),
        // Only a press that names an account names one: the conversation's own is filled in at planning, and moved off
        // there where it cannot serve (agents-store.ts conversationProfile).
        ...opt("account", routing?.account),
        ...opt("model", routing?.model ?? profile.model),
        conversationId: ask.conversationId,
        prompt: "",
        messageId: id,
    };
    return { id, voice: "person", ...opt("actor", ask.actor), ...opt("speaker", ask.speaker), queuedAt: Date.now(), turn, continues: true };
};

/**
 * Books a Continue for later (agent.queueContinue): a continuation booked as a scheduled send is, by the same booking
 * rules. A time already past carries on now, as a Continue pressed now does. The same id booked twice is booked once.
 */
export const bookContinuation = async (services: Services, ask: ContinueAsk, now: number = Date.now()): Promise<ContinueBooked> => {
    const id = ask.messageId ?? randomUUID();
    if (services.conversations.queued(ask.conversationId).items.some((item) => item.id === id)) {
        return "booked";
    }
    const item = continuationItem(services, ask, id);
    if (item === undefined) {
        return "unknown";
    }
    // A reopen is waited out where the continuation goes: who serves it, as its item names them.
    const booking = bookingOfAsk(services, { ...ask, agent: item.turn.agent, account: item.turn.account }, now);
    if (unbookable(booking)) {
        return { invalid: "invalid" in booking ? booking.invalid : booking.why };
    }
    if (booking === undefined) {
        return (await continueQueued(services, item)) === undefined ? "busy" : "started";
    }
    await services.conversations.send(ask.conversationId, { kind: "queue-scheduled", item, booking }).settled;
    services.logger.info({ conversationId: ask.conversationId, until: booking.until, after: booking.after?.conversationId }, "admission: a continuation is booked");
    // (2026-11-22) A Continue booked for a time is work booked as a scheduled send is: checked against the computer's
    // settings the same way, never waited for (hosts/power/host-power.ts).
    void checkBookedPower(services, ask.conversationId, booking);
    return "booked";
};
