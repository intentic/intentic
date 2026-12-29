import {
    ATTACHMENT_LIMIT,
    type ConversationQueue,
    MessageVoiceSchema,
    type QueuedReopen,
    QueuedReopenSchema,
    type QueuedServing,
    type QueuePause,
    QueuePauseSchema,
    turnHasWords,
    withRuntimeDefaults,
    WordlessTurnSchema,
} from "@intentic/sandbox-contract/schemas/agent";
import { mentionPaths } from "@intentic/sandbox-contract/text/mentions";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { SessionOwnerSchema } from "@intentic/sandbox-contract/schemas/agents";
import { TurnSpeakerSchema } from "@intentic/sandbox-contract/schemas/speaker";
import { z } from "zod";
import { opt } from "../../opt.js";

// A conversation's waiting messages as its actor keeps them: each one the whole request it will start or be said into,
// so a restart loses nothing a sender handed over, and the card shows the words alone. Pure: the actor's `decide` applies
// these one event at a time, and every change moves the revision, since two windows edit the same queue.

// The other thing a booked message can wait for besides an instant: another conversation's work, in the workspace
// (turn-resume.ts, releaseBooked). `since` is when the booking was made: a stopped or failed conversation counts only once
// work of its was landed after it. `turn` waits for less: that conversation's turn ending clean with work to look at,
// landed or not (work-landed.ts, turnRested), what a review booked on a session still at work waits by (AgentTurn.sendAfterTurn).
// `ended` for the least: that conversation being over, however it ended (isOver), what a batch running a few of its sessions
// at a time waits by (AgentTurn.sendAfterEnd).
// Kept on the land's record rather than beside it, so a daemon a rollback lands on reads a land booking, which only
// waits longer, rather than no booking at all, which would send it at once.
const AfterLandSchema = z.object({ conversationId: z.string(), since: z.number(), turn: z.literal(true).optional(), ended: z.literal(true).optional() });
export type AfterLand = z.infer<typeof AfterLandSchema>;

/** Whether it waits for that conversation's turn to end rather than for its work to land, which is all a card tells apart. */
export const afterTurnOf = (after: AfterLand | undefined): true | undefined => after?.turn ?? after?.ended;

// The request a queued message makes: the words and who serves the turn they start, as its sender named them. Whether it
// must say something is the item's rule, below: a booked continuation keeps its routing and no words.
const QueuedTurnSchema = z.intersection(WordlessTurnSchema, z.object({ conversationId: z.string() }));

const QueuedItemSchema = z.object({
    // The message's id, which its request carries too (`messageId`): what a resend, an edit and a removal name.
    id: z.string(),
    voice: MessageVoiceSchema,
    // Who sent it, as the daemon verified them; what the turn it reaches is attributed to.
    actor: z.string().optional(),
    // The same, whole (schemas/speaker.ts): what the row it opens says spoke it.
    speaker: TurnSpeakerSchema.optional(),
    // The verified member who sent it: the owner of a conversation this message opens.
    owner: SessionOwnerSchema.pick({ email: true, name: true }).optional(),
    // The fence its sender works behind, which a conversation this message opens is born inside.
    areas: z.array(z.string()).readonly().optional(),
    // Added 2026-10-26, optional: the service the turn it starts acts as (seams/turn-starter.ts `runAs`), latched into the
    // conversation's `services` when it is taken off the queue. A message queued before it acts for nobody extra.
    runAs: z.string().optional(),
    // The source of outside words in it; whatever turn it reaches is tainted by it.
    outside: z.string().optional(),
    queuedAt: z.number(),
    // The queue's revision when this message was last written.
    revision: z.number(),
    turn: QueuedTurnSchema,
    // A person's scheduled send carries its own booking: when it goes by itself (ms), or whose landed work (or ended
    // turn) it goes after, never both. Each message its own, so booking one never re-times another. Absent on a message that goes as
    // soon as the conversation is free.
    until: z.number().optional(),
    after: AfterLandSchema.optional(),
    // What an instant booking waits out when it is an allowance's reopen rather than a time somebody chose: the account
    // it was booked for, by the composer (`sendAtReopen`) or by the sandbox (allowance-gate.ts). Goes with the booking: a
    // new one replaces it, a move to another account keeps it, which is how a window knows the wait is no longer needed.
    reopenOf: QueuedReopenSchema.optional(),
    // A continuation, not words (agent.run `continues`, booked for later): it carries the conversation on from where its
    // last turn stopped, its prompt empty, and goes alone (turn-admission.ts, together). A turn that starts before it
    // goes makes it moot (`superseded`).
    continues: z.literal(true).optional(),
})
    // Words say something; a continuation says nothing by design. Read through the words rule, the one Continue booked
    // for a reopen made its whole conversation unreadable at the next boot, and the roster lost it (2026-11-07).
    .refine((item) => item.continues === true || turnHasWords(item.turn), { message: "prompt or attachments required", path: ["turn"] });
export type QueuedItem = z.infer<typeof QueuedItemSchema>;

// The queue-level `paused`, `until` and `after` are two things. A `stopped` or `refused` pause is a hold on the messages
// that carry no booking: they wait for a press. A `scheduled` pause, with `until` or `after`, is never a hold here: it is
// the soonest of the messages' own bookings, derived on every write (`next`), so an editor older than per-message
// bookings draws when something goes, and an older daemon a rollback lands on holds everything until then rather than
// sending every booked message at its boot.
export const TurnQueueSchema = z.object({
    items: z.array(QueuedItemSchema),
    revision: z.number(),
    paused: QueuePauseSchema.optional(),
    // The soonest booked message's instant (ms), on a `scheduled` queue.
    until: z.number().optional(),
    // Or, when no booked message waits for an instant, the first one's land; only on a `scheduled` queue too.
    after: AfterLandSchema.optional(),
});
export type TurnQueue = z.infer<typeof TurnQueueSchema>;

// What a booked message waits for: an instant, or another conversation's work landing. Exactly one. An instant may say
// it is an allowance's reopen (`reopenOf`).
export type Booking =
    | { readonly until: number; readonly after?: undefined; readonly reopenOf?: QueuedReopen | undefined }
    | { readonly after: AfterLand; readonly until?: undefined; readonly reopenOf?: undefined };

// The holds a press lets go: a Stop, or a refusal at the door. Neither touches a booked message.
export type QueueHold = Exclude<QueuePause, "scheduled">;

// The booking one message waits by, if any.
export const bookingOfItem = (item: Pick<QueuedItem, "until" | "after" | "reopenOf">): Booking | undefined => {
    if (item.until !== undefined) {
        return { until: item.until, ...opt("reopenOf", item.reopenOf) };
    }
    return item.after === undefined ? undefined : { after: item.after };
};

export const isBooked = (item: Pick<QueuedItem, "until" | "after">): boolean => item.until !== undefined || item.after !== undefined;

// Messages that go out as one turn: one person's in a row, joined as the composer always joined them; anything else
// alone, since the sandbox's own words stand as a card of their own. Never two senders: a turn has one owner and fence.
// Never more files than one turn may carry (ATTACHMENT_LIMIT) either: the run stops before the message that would take
// it past, which goes next, said into this turn or as its own. A joined turn past the limit once ran, and its hold on a
// spent allowance then failed the schema it is kept under, so a restart lost the turn and its booking without a word
// (limit-hold.ts, 2026-10-10). The first message always goes: the schema already held it to the limit when it was sent.
// A continuation goes alone too: it carries no words to join, and starts the turn its own way (continuation.ts).
export const together = (items: readonly QueuedItem[]): readonly QueuedItem[] => {
    const first = items[0];
    if (first === undefined || first.voice !== "person" || first.continues === true) {
        return items.slice(0, 1);
    }
    let files = 0;
    const end = items.findIndex((item, index) => {
        files += item.turn.attachments?.length ?? 0;
        return item.voice !== "person" || item.continues === true || item.actor !== first.actor || (index > 0 && files > ATTACHMENT_LIMIT);
    });
    return items.slice(0, end === -1 ? items.length : end);
};

/** What goes as soon as the conversation is free and nothing holds it: every message not booked for later. */
export const waitingOf = (queue: Pick<TurnQueue, "items">): readonly QueuedItem[] => queue.items.filter((item) => !isBooked(item));

/** The messages booked for later, each by its own booking. */
export const bookedItemsOf = (queue: Pick<TurnQueue, "items">): readonly QueuedItem[] => queue.items.filter(isBooked);

/**
 * Whether a person booked this conversation's Continue for a time (or a land) of their own. That is when its held turn goes,
 * and every clock the sandbox keeps for that turn gives way: a spent allowance's reset, an outage's or a stop's retries, a
 * memory kill's release. Until 2026-12-27 those fired beside it, and the turn they started dropped the booking as moot
 * (`superseded`): a turn a person had put off to 21:00 ran at the reset at 20:00 all the same.
 */
export const continueBooked = (queue: Pick<TurnQueue, "items">): boolean => queue.items.some((item) => item.continues === true && isBooked(item));

/** The hold on the unbooked messages, if any: a `scheduled` pause is only the soonest booking, never a hold. */
export const holdOf = (queue: Pick<TurnQueue, "paused">): QueueHold | undefined =>
    queue.paused === "stopped" || queue.paused === "refused" ? queue.paused : undefined;

// The soonest booking among the messages: the earliest instant, or, with none, the first message waiting on a land.
const soonestOf = (items: readonly QueuedItem[]): Booking | undefined => {
    const instants = items.flatMap((item) => (item.until === undefined ? [] : [item.until]));
    if (instants.length > 0) {
        return { until: Math.min(...instants) };
    }
    const after = items.find((item) => item.after !== undefined)?.after;
    return after === undefined ? undefined : { after };
};

// A message with this booking in place of whatever it had; undefined takes its booking off.
const rebooked = (item: QueuedItem, booking: Booking | undefined): QueuedItem => {
    const { until: _until, after: _after, reopenOf: _reopenOf, ...rest } = item;
    return { ...rest, ...opt("until", booking?.until), ...opt("after", booking?.after), ...opt("reopenOf", booking?.reopenOf) };
};

export const NO_QUEUE: TurnQueue = { items: [], revision: 0 };

// What an edit or a removal found: done, the message changed since it was read, or it is no longer waiting.
export type QueueChange = "done" | "stale" | "missing";

// The next queue: its revision moved, and its queue-level fields derived from what it now holds. The hold stands only
// while an unbooked message is left for it to hold; otherwise, while anything is booked, the queue reads `scheduled` at
// its soonest booking (the shadow above).
const next = (queue: TurnQueue, items: readonly QueuedItem[], hold: QueueHold | undefined): TurnQueue => {
    const holding = hold !== undefined && items.some((item) => !isBooked(item)) ? hold : undefined;
    const soonest = holding === undefined ? soonestOf(items) : undefined;
    return {
        items: [...items],
        revision: queue.revision + 1,
        ...opt("paused", holding ?? (soonest === undefined ? undefined : "scheduled")),
        ...opt("until", soonest?.until),
        ...opt("after", soonest?.after),
    };
};

// The ids a change names, or every message's when it names none: an older editor names none, and meant the whole queue.
const named = (queue: TurnQueue, ids: readonly string[] | undefined): ReadonlySet<string> => new Set(ids ?? queue.items.map((item) => item.id));

/**
 * Joins the end of the queue; a person's message lets a Stop's or a refusal's hold go, since sending again is them saying
 * so. A booked message is not held, and stays on its time: sending something now says nothing about it.
 */
export const joined = (queue: TurnQueue, item: Omit<QueuedItem, "revision">): TurnQueue => {
    if (queue.items.some((waiting) => waiting.id === item.id)) {
        return queue;
    }
    const person = item.voice === "person";
    return next(queue, [...queue.items, rebooked({ ...item, revision: queue.revision + 1 }, undefined)], person ? undefined : holdOf(queue));
};

/**
 * Joins the end of the queue booked by `booking`: a person's scheduled send, for an instant (a time they chose, a spent
 * allowance's reopen) or for after another conversation's work lands. Its own booking only: every other message keeps
 * whatever it waits for, and a hold on the unbooked ones stands.
 */
export const scheduled = (queue: TurnQueue, item: Omit<QueuedItem, "revision">, booking: Booking): TurnQueue => {
    if (queue.items.some((waiting) => waiting.id === item.id)) {
        return queue;
    }
    return next(queue, [...queue.items, rebooked({ ...item, revision: queue.revision + 1 }, booking)], holdOf(queue));
};

/**
 * Books the messages named by another booking, whatever held them before, or every message when none are named; the
 * rest keep theirs. An empty queue has nothing to book.
 */
export const rescheduled = (queue: TurnQueue, booking: Booking, ids?: readonly string[]): TurnQueue => {
    if (queue.items.length === 0) {
        return queue;
    }
    const these = named(queue, ids);
    return next(
        queue,
        queue.items.map((item) => (these.has(item.id) ? rebooked(item, booking) : item)),
        holdOf(queue),
    );
};

/**
 * Drops the continuations a turn starting now makes moot: "carry on from where it stopped" names a stop this turn has
 * already moved past, as the held turn it supersedes does. Words stay, whatever they wait for.
 */
export const superseded = (queue: TurnQueue): TurnQueue =>
    queue.items.some((item) => item.continues === true)
        ? next(
              queue,
              queue.items.filter((item) => item.continues !== true),
              holdOf(queue),
          )
        : queue;

/** Takes out what a turn just delivered. */
export const taken = (queue: TurnQueue, ids: readonly string[]): TurnQueue =>
    next(
        queue,
        queue.items.filter((item) => !ids.includes(item.id)),
        holdOf(queue),
    );

// The queue with these messages at its head, booked by nothing, and held or not as `hold` says.
const ahead = (queue: TurnQueue, items: readonly Omit<QueuedItem, "revision">[], hold: QueueHold | undefined): TurnQueue => {
    const back = items.filter((item) => !queue.items.some((waiting) => waiting.id === item.id));
    return next(queue, [...back.map((item) => rebooked({ ...item, revision: queue.revision + 1 }, undefined)), ...queue.items], hold);
};

/**
 * Puts back at the head what a refusal handed back, held until somebody says go, since sending it again as it is refuses
 * again, or what a stop called back before it was sent. A booked message behind them keeps its time.
 */
export const returned = (queue: TurnQueue, items: readonly Omit<QueuedItem, "revision">[], reason: QueueHold = "refused"): TurnQueue => ahead(queue, items, reason);

/** A message out of the queue with the run that is to deliver it, whose turn nothing on disk holds yet (decide/outgoing-decide.ts). */
export interface OutgoingItem {
    readonly run: string;
    readonly item: Omit<QueuedItem, "revision">;
    // A stop landed on that run before its turn began.
    readonly stopped?: true;
}

/**
 * The queue as the entry stores it: what is on its way out still at its head, so a restart finds it where it was, ahead
 * of what waits behind it. One a stop landed on is held there, as a stop holds what waits.
 */
export const storedQueue = (queue: TurnQueue, outgoing: readonly OutgoingItem[]): TurnQueue =>
    outgoing.length === 0
        ? queue
        : ahead(
              queue,
              outgoing.map(({ item }) => item),
              outgoing.some(({ stopped }) => stopped === true) ? "stopped" : holdOf(queue),
          );

/**
 * Holds the unbooked messages, for the reason given; nothing unbooked waiting has nothing to hold. A booked message is the
 * person's own appointment, which a stop (the one hold made this way) does not undo: it goes at its time.
 */
export const hold = (queue: TurnQueue, reason: QueueHold): TurnQueue =>
    waitingOf(queue).length === 0 || holdOf(queue) === reason ? queue : next(queue, queue.items, reason);

/**
 * Lets go the hold and the bookings of the messages named, or of every message when none are named: a press on Resume or
 * Send now, or a booking's time come. A due booking lifts a Stop's hold too, so what that held goes along with it.
 */
export const released = (queue: TurnQueue, ids?: readonly string[]): TurnQueue => {
    const these = named(queue, ids);
    if (holdOf(queue) === undefined && !queue.items.some((item) => these.has(item.id) && isBooked(item))) {
        return queue;
    }
    return next(
        queue,
        queue.items.map((item) => (these.has(item.id) && isBooked(item) ? rebooked(item, undefined) : item)),
        undefined,
    );
};

/* A PERSON'S PICK OF THE ACCOUNT GOES WITH THE WORDS IT WAS MADE FOR. A press on held words names the account the person
   picked by hand (`accountPicked`), which their turn then runs on whatever the records say of it (turn-facts.ts
   accountRouteOf). Dropped here, the words named only the account the pick had already pinned to the conversation, which
   reads as nothing new, so a Resume on words held behind a spent account moved them to another account: the move the
   pick was made to stop. Fixed for a send on 2026-11-12, for the queue's moves on 2026-12-17. A pick rides only onto the
   account it picked: the one the press names, or the words' own where the move keeps them on it. */
const pickedOn = (turn: QueuedItem["turn"], routing: ResumeRouting): true | undefined =>
    routing.account !== undefined && (routing.accountPicked === true || (turn.account === routing.account && turn.accountPicked === true)) ? true : undefined;

/**
 * Points each person's waiting message the press names (every one, when it names none) at who it names to serve it: the
 * usual answer to a refusal that held them, and what a pick in the model picker does to words already waiting
 * (agent.queueReroute, agent.pick). No model named keeps each message's own, since an unloaded catalog has no pick to
 * send; no effort named keeps its own too, and a move onto another model names that model's (a tier may mean nothing
 * there). Neither is kept onto another provider, where a model id names nothing: the words take that one's default.
 * A hand pick of the account rides along (pickedOn).
 */
export const rerouted = (queue: TurnQueue, routing: ResumeRouting, ids?: readonly string[]): TurnQueue => {
    const these = named(queue, ids);
    // Already served as named: nothing to write, so a pick that changes nothing for these moves no revision.
    const servedSo = (turn: QueuedItem["turn"]): boolean =>
        turn.agent === routing.agent &&
        turn.harness === routing.harness &&
        turn.account === routing.account &&
        (routing.accountPicked !== true || turn.accountPicked === true) &&
        (routing.model === undefined || turn.model === routing.model) &&
        (routing.effort === undefined || turn.effort === routing.effort);
    const moving = (item: QueuedItem): boolean => item.voice === "person" && these.has(item.id) && !servedSo(item.turn);
    if (!queue.items.some(moving)) {
        return queue;
    }
    const moved = (item: QueuedItem): QueuedItem => {
        if (!moving(item)) {
            return item;
        }
        const { agent: _agent, harness: _harness, account: _account, accountPicked: _picked, model, effort, ...turn } = item.turn;
        const own = withRuntimeDefaults(item.turn).agent === routing.agent;
        const routed = {
            ...turn,
            agent: routing.agent,
            harness: routing.harness,
            ...opt("account", routing.account),
            ...opt("accountPicked", pickedOn(item.turn, routing)),
            ...opt("model", routing.model ?? (own ? model : undefined)),
            ...opt("effort", routing.effort ?? (own ? effort : undefined)),
        };
        return { ...item, revision: queue.revision + 1, turn: routed };
    };
    return next(queue, queue.items.map(moved), holdOf(queue));
};

// The one message named, if it still reads as it did at `revision`.
const changing = (queue: TurnQueue, id: string, revision: number): QueueChange | QueuedItem => {
    const item = queue.items.find((waiting) => waiting.id === id);
    if (item === undefined) {
        return "missing";
    }
    return item.revision === revision ? item : "stale";
};

/** Takes one message back out, unless it was reworded since it was read. */
export const removed = (queue: TurnQueue, id: string, revision: number): { readonly queue: TurnQueue; readonly change: QueueChange } => {
    const item = changing(queue, id, revision);
    if (typeof item === "string") {
        return { queue, change: item };
    }
    return {
        queue: next(
            queue,
            queue.items.filter((waiting) => waiting !== item),
            holdOf(queue),
        ),
        change: "done",
    };
};

/** Rewords one message where it stands, unless somebody reworded it since it was read. */
export const edited = (queue: TurnQueue, id: string, revision: number, text: string): { readonly queue: TurnQueue; readonly change: QueueChange } => {
    const item = changing(queue, id, revision);
    if (typeof item === "string") {
        return { queue, change: item };
    }
    // The mentions are read out of the words, so new words carry their own; a chosen file stays chosen.
    const { mentions: _read, ...turn } = item.turn;
    const mentions = mentionPaths(text).filter((path) => !(turn.attachments ?? []).includes(path));
    const rewritten: QueuedItem = { ...item, revision: queue.revision + 1, turn: { ...turn, prompt: text, ...(mentions.length > 0 ? { mentions } : {}) } };
    return {
        queue: next(
            queue,
            queue.items.map((waiting) => (waiting === item ? rewritten : waiting)),
            holdOf(queue),
        ),
        change: "done",
    };
};

// Who a person's waiting words go on, as their request names it: what a window compares with its own pick, since the
// words go there by themselves whatever the composer says now. The sandbox's and an agent's take the conversation's
// routing when they go (turn-admission.ts onCurrentRouting), and a continuation carries on where the conversation runs.
const servingOf = (item: QueuedItem): QueuedServing | undefined => {
    if (item.voice !== "person" || item.continues === true) {
        return undefined;
    }
    const { agent, harness } = withRuntimeDefaults(item.turn);
    const { model, effort, account } = item.turn;
    return { agent, harness, ...opt("model", model === "" ? undefined : model), ...opt("effort", effort), ...opt("account", account) };
};

/**
 * The queue as every window shows it: the words, their files, whose they are, when each booked one goes and who serves
 * it, never the rest of the request behind them. The queue-level booking is the soonest, for editors that read only that.
 */
export const queueView = (queue: TurnQueue): ConversationQueue => ({
    items: queue.items.map((item) => ({
        id: item.id,
        text: item.turn.prompt,
        ...(item.turn.attachments === undefined || item.turn.attachments.length === 0 ? {} : { attachments: [...item.turn.attachments] }),
        voice: item.voice,
        queuedAt: item.queuedAt,
        revision: item.revision,
        ...opt("until", item.until),
        ...opt("after", item.after?.conversationId),
        ...opt("afterTurn", item.until === undefined ? afterTurnOf(item.after) : undefined),
        ...opt("reopenOf", item.until === undefined ? undefined : item.reopenOf),
        ...opt("serves", servingOf(item)),
        ...opt("continues", item.continues),
    })),
    revision: queue.revision,
    ...(queue.paused === undefined ? {} : { paused: queue.paused }),
    ...opt("until", queue.paused === "scheduled" ? queue.until : undefined),
    ...opt("after", queue.paused === "scheduled" ? queue.after?.conversationId : undefined),
});
