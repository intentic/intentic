import { randomUUID } from "node:crypto";
import { perDaemon } from "./durable/daemon-memory.js";
import { addListenerMessage, consumeInbox, type ListenerEntry } from "./durable/inbox-store.js";
import { type LeftOut, newestWithin } from "./durable/newest-lines.js";
import { runningFireIn } from "./durable/running-fire.js";
import { channelAnswerSink } from "../extensions/listener/listener-outbox.js";
import type { AgentOrigin } from "@intentic/sandbox-contract/schemas/agent";
import type { ListenerMessage, ListenerStop, ListenerStopAnswer } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { Trigger } from "@intentic/sandbox-contract/schemas/automations";
import { Delayer } from "@intentic/base/async";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import type { Services } from "../composition.js";
import type { ExtensionHost } from "../capabilities/extension-inventory/installed-extensions.js";
import { opt } from "../opt.js";
import { CHANNEL_SESSION_TTL_MS, THREAD_SESSION_TTL_MS } from "../sessions/thread-sessions.js";
import { threadKey } from "../seams/thread-key.js";
import { FIRE_DAILY_MAX_DEFAULT } from "@intentic/sandbox-contract/schemas/automations";
import { sessionStart, startsUnder } from "../guard/actions.js";
import { historyAuthor, messageInput, messageLine } from "../blocks/inputs.js";
import { declaredListener, wakeSourceFor } from "./fire/wake-source.js";
import { guard } from "../guard/guard.js";
import { doorMinute, overDailyCeiling } from "./fire/door-admission.js";
import { mintConversationId } from "./fire/fire-sessions.js";
import { fireOnThread } from "./fire/automation-fire.js";
import { PAYLOAD_MAX } from "./fire/run-fire.js";
import type { TurnStream } from "./fire/fire-options.js";
import { TITLE_MAX } from "../seams/conversation-title.js";
import type { AutomationRecord } from "./automations-store.js";
import { type SenderLane, senderLane } from "./senders.js";

// Provider sources hold a live connection (Discord gateway) and dispatch normalized messages here; listener automations
// fire through the same guard/wake/run-history path as schedule and event automations.
// The daemon holds a provider connection only while an enabled listener automation and its capability both exist; the
// reconciler connects/disconnects on a poll tick.
// A conversation is a thread (sessions/thread-sessions.ts): the provider's own thread when the message names one (a
// Discord thread, a Slack thread), else the channel. Messages resume the same conversation and session until quiet past
// THREAD_SESSION_TTL_MS for a thread, CHANNEL_SESSION_TTL_MS for a channel, then start fresh. Who sent the message picks
// its lane (senders.ts): the role the wake wears and whether a person releases it. Batches and threads are keyed by
// lane as well as thread, so a burst from two people the automation answers as different agents becomes two wakes,
// never one. A message for a thread whose turn is running goes into that turn, between its tool calls, when the runtime
// takes words mid-turn and the sender needs nobody's release; otherwise it waits and fires once the turn ends.
// Provider threads of one automation are worked on side by side, up to `THREADS_AT_ONCE` (fire/automation-fire.ts); a
// message beyond that, or a channel-level one meeting any other fire of its automation, waits its turn and the channel
// is told it is queued (scheduler.ts, FireLanes).

// Quiet gap that ends a burst; the timer restarts on every message so a burst keeps coalescing into one wake.
export const DEBOUNCE_MS = 750;

// What a triggering message contributes to the conversation it opens or resumes: origin, board title, thread key, and
// the live reply sink when the source streams back.
export interface MessageContext {
    // The durable inbox rows (durable/inbox-store.ts) this message, or batch, stands for: let go once a fire journalled them,
    // its own or the one whose turn took them, or they were dropped on purpose.
    readonly inboxIds?: readonly string[];
    // The recorded inputs it stands for (blocks/inputs-store.ts), every message's of a batch.
    readonly inputs?: readonly string[];
    readonly origin: AgentOrigin;
    readonly title: string;
    // Thread-sessions key for this message's thread (or channel) and lane, computed at push time; a batch's key is its
    // newest message's, which is the same key since the batcher itself is keyed by it.
    readonly thread: string;
    // How long the thread keeps its conversation once quiet: longer for a provider's thread, which is one topic, than
    // for a channel, which carries many.
    readonly ttlMs: number;
    // What the sender's rule decided; every message in a batch shares one, by construction of the batcher key.
    readonly lane: SenderLane;
    readonly stream?: TurnStream;
}

export interface MessageBatcher {
    readonly push: (line: string, context: MessageContext) => void;
}

// What a batcher may do beyond batching: hand a message to the turn its own fire is running (answering whether that
// turn took it), and say when it holds nothing, so whoever keeps batchers per thread can let it go.
export interface BatcherOptions {
    readonly steer?: (conversationId: string, line: string, context: MessageContext) => Promise<boolean>;
    readonly onIdle?: () => void;
    // A message the running turn took: no fire of its own will journal it, so its inbox row goes here.
    readonly consumed?: (context: MessageContext) => Promise<void>;
    // What a batch too large for one wake left out (durable/newest-lines.ts); its inbox rows go with the batch's.
    readonly leftOut?: (left: LeftOut) => void;
}

// Batches lines into one wake per debounce window; lines arriving mid-run go into the running turn when `steer` takes
// them, else accumulate and fire once more, immediately, when it finishes.
// A fire already running elsewhere is queued rather than dropped, by the fire itself.
export const createMessageBatcher = (
    fire: (payload: string, context: MessageContext, opened: (conversationId: string) => void) => Promise<void>,
    onError: (error: unknown) => void,
    debounceMs = DEBOUNCE_MS,
    options: BatcherOptions = {},
): MessageBatcher => {
    let pending: string[] = [];
    // Context for the next fire; the newest message in the batch wins. Undefined means nothing is batched.
    let pendingContext: MessageContext | undefined;
    let running = false;
    // The conversation the running fire opened, once it has: where a mid-run message can go.
    let live: string | undefined;
    // Mid-run messages go into the turn one at a time, so they land in the order they were sent.
    let steering: Promise<void> = Promise.resolve();
    const quiet = new Delayer<void>(debounceMs);
    const flush = async (): Promise<void> => {
        if (running || pending.length === 0 || pendingContext === undefined) {
            if (!running && pending.length === 0) {
                options.onIdle?.();
            }
            return;
        }
        running = true;
        const batch = pending;
        const context = pendingContext;
        pending = [];
        pendingContext = undefined;
        try {
            const { payload, leftOut } = newestWithin(batch, PAYLOAD_MAX);
            if (leftOut !== undefined) {
                options.leftOut?.(leftOut);
            }
            await fire(payload, context, (conversationId) => {
                live = conversationId;
            });
        } catch (error) {
            onError(error);
        } finally {
            running = false;
            live = undefined;
            void flush();
        }
    };
    const enqueue = (line: string, context: MessageContext): void => {
        pending.push(line);
        // The batch stands for every message folded into it, whichever context wins.
        const inboxIds = [...(pendingContext?.inboxIds ?? []), ...(context.inboxIds ?? [])];
        const inputs = [...(pendingContext?.inputs ?? []), ...(context.inputs ?? [])];
        const carried = pendingContext?.stream;
        if (context.stream !== undefined) {
            // Ends the superseded sink so its held-open response isn't left hanging on a stream that won't fire.
            carried?.end();
        }
        // Reply sink carries from the newest message with one; a follow-up can't drop an earlier held-open response.
        pendingContext = { ...context, inboxIds, inputs, ...opt("stream", context.stream ?? carried) };
        void quiet.trigger(flush);
    };
    // Into the running turn, when its runtime takes words and the sender needs nobody's release; a message the turn did
    // not take waits for the next fire like any other.
    const steerOrEnqueue = async (steer: NonNullable<BatcherOptions["steer"]>, conversationId: string, line: string, context: MessageContext): Promise<void> => {
        let taken = false;
        try {
            taken = await steer(conversationId, line, context);
        } catch (error) {
            onError(error);
        }
        if (!taken) {
            enqueue(line, context);
            return;
        }
        // The running turn answers it through its own sink; this message's sink only hears that it was taken.
        await options.consumed?.(context);
        context.stream?.steered?.();
        context.stream?.end();
    };
    return {
        push: (line, context) => {
            const { steer } = options;
            if (running && live !== undefined && steer !== undefined && !context.lane.requireApproval) {
                const conversationId = live;
                steering = steering.then(() => steerOrEnqueue(steer, conversationId, line, context));
                return;
            }
            enqueue(line, context);
        },
    };
};

// Per-thread queues (a thread key names the automation and the lane too), one set per daemon (durable/daemon-memory.ts) so
// every dispatch path shares the same serialization. A batcher with nothing pending and nothing running lets itself go.
const batchersOf = perDaemon(() => new Map<string, MessageBatcher>());

// A channel is a door strangers knock on too, so it holds the same two ceilings as the webhook and the public doors
// (door-admission.ts): messages a minute per sender, so one person flooding a channel cannot drive a wake per line, and
// wakes a day per automation, since each one is billed to the owner. A module singleton like the batchers.
const overMinute = doorMinute();
// Per sender per automation; a person typing fast stays well under it, a script looping on a channel does not.
export const LISTENER_RATE_MAX = 30;
// Wakes per UTC day per automation; a listener trigger names no ceiling of its own, so the webhook's default holds.
const LISTENER_DAILY_MAX = FIRE_DAILY_MAX_DEFAULT;

// Where a message's conversation lives: its thread inside the channel when it names one, else the channel itself.
const roomOf = (message: ListenerMessage): string => (message.thread === undefined ? message.channelId : `${message.channelId}/${message.thread}`);

// The words a mid-run message reaches the running turn in: what it is, then the event itself, sealed as outside content
// exactly as a wake's payload is.
const steerText = (line: string, provider: string): string =>
    `Another message arrived in this conversation while you work. It is one JSON event, shaped like the ones you woke on; take it into account in this same turn, and answer it in your reply.\n\n${wrapOutsideContent(line, { source: provider })}`;

// Board/tab title for the conversation this message opens: the message's first line, since every fire of an automation
// shares the same configured prompt.
// A content-less event falls back to naming what happened.
const titleOf = (message: ListenerMessage): string => {
    const line = message.content
        .split("\n")
        .find((candidate) => candidate.trim() !== "")
        ?.trim();
    return (line !== undefined ? `${message.author.name}: ${line}` : `${message.provider} ${message.type}`).slice(0, TITLE_MAX);
};

// Whether a listener trigger's filters admit this message: everything about the message itself, nothing yet about who
// sent it. An absent filter admits.
const triggerAdmits = (trigger: Extract<Trigger, { kind: "listener" }>, message: ListenerMessage): boolean =>
    trigger.provider === message.provider &&
    (trigger.channelId === undefined || trigger.channelId === message.channelId || message.channelAliases?.includes(trigger.channelId) === true) &&
    (trigger.eventType === undefined || trigger.eventType === message.type) &&
    (trigger.mentioned !== true || message.mentioned === true) &&
    (trigger.branch === undefined || trigger.branch === message.branch);

// A message into the turn running in this conversation, `steer` answering whether the turn took it. Its fire's journal row
// takes the message in first, its inbox row still standing, and is given back as it was where the turn turns the message
// away: a restart between any two of these finds the message once, on the row (which names the inbox row it took over) or
// in the inbox, and the fire comes back with what its turn had been told. Until 2026-12-29 the inbox row went as the turn
// took it and the fire's row held only what the fire was set off with, so a restart before the turn ended lost it. The
// row goes with the run, and the message with it. Refused where the row cannot be written: it waits for a fire of its own.
// A turn no fire is running (a person's own, in the same conversation) keeps what is said into it in its run's log.
const steeredDurably = async (services: Services, conversationId: string, line: string, context: MessageContext, steer: () => Promise<boolean>): Promise<boolean> => {
    const fire = runningFireIn(services, conversationId);
    if (fire === undefined) {
        return await steer();
    }
    const { payload, inputs, inboxIds } = fire.row();
    // Past the cap the oldest go, as in a batch: the turn has had them all, and they are only for a fire that comes back.
    const { payload: grown } = newestWithin([...(payload === undefined || payload === "" ? [] : payload.split("\n")), line], PAYLOAD_MAX);
    const taken = { payload: grown, inputs: [...(inputs ?? []), ...(context.inputs ?? [])], inboxIds: [...(inboxIds ?? []), ...(context.inboxIds ?? [])] };
    if (!(await fire.write(taken))) {
        return false;
    }
    let steered = false;
    try {
        steered = await steer();
        return steered;
    } finally {
        if (!steered) {
            await fire.write({ payload, inputs, inboxIds });
        }
    }
};

// One thread's batcher: each wake it lets through re-reads the automation, spends from the day, then fires on the
// thread; a message arriving while that turn runs goes into it.
const listenerBatcher = (services: Services, id: string, provider: ListenerMessage["provider"], debounceMs: number, key: string): MessageBatcher =>
    createMessageBatcher(
        (payload, context, opened) => fireBatch(services, id, payload, context, opened),
        (error) => {
            services.logger.error({ err: error, automation: id }, "automation run failed");
            void services.activity
                .append({
                    provider,
                    direction: "system",
                    type: "dispatch.failed",
                    automationIds: [id],
                    outcome: "error",
                    error: String(error),
                })
                .catch((appendError: unknown) => services.logger.warn({ err: appendError }, "activity append failed"));
        },
        debounceMs,
        {
            // One blocked while the messages before it were going in waits for the next fire, which leaves it out.
            steer: async (conversationId, line, context) => {
                const steered =
                    (await services.blocks.still(context.inputs ?? [], line)).stoppedBy === undefined &&
                    (await admittedUnheld(services, id, context.lane)) &&
                    (await steeredDurably(
                        services,
                        conversationId,
                        line,
                        context,
                        async () => (await services.turns.steer(conversationId, { text: steerText(line, provider), voice: "sandbox", outside: provider })) === true,
                    ));
                if (steered) {
                    await services.blocks.taken(context.inputs ?? [], conversationId);
                }
                return steered;
            },
            onIdle: () => batchersOf.of(services).delete(key),
            consumed: (context) => consumeInbox(services, context.inboxIds ?? []),
            leftOut: (left) => services.logger.warn({ automation: id, provider, ...left }, "listener: more messages waited than one wake is handed, the oldest were left out"),
        },
    );

// Whether a message from this lane would start a turn with nobody's release: the session-start rule every fire is held
// to (the owner's guardrail for its source, the automation's own approval and countdown, the lane's hold). Only such a message
// may go into a turn already running; anything a person would have had to release waits for its own fire, and its hold.
export const admittedUnheld = async (
    services: Pick<Services, "automations" | "guardrails"> & ExtensionHost,
    automationId: string,
    lane: SenderLane,
): Promise<boolean> => {
    const automation = await services.automations.get(automationId);
    if (automation === undefined || !automation.enabled) {
        return false;
    }
    const source = await wakeSourceFor(services, automation.trigger);
    const verdict = guard(sessionStart, {
        source,
        rule: (await services.guardrails.resolve(...startsUnder(source))).rule,
        ...opt("requireApproval", automation.requireApproval === true || lane.requireApproval ? true : undefined),
        ...opt("holdForSeconds", automation.holdForSeconds),
    });
    return verdict.effect === "allow";
};

const fireBatch = async (services: Services, id: string, payload: string, context: MessageContext, opened: (conversationId: string) => void): Promise<void> => {
    const fresh = await services.automations.get(id);
    if (fresh === undefined || !fresh.enabled || fresh.trigger.kind !== "listener") {
        // Disabled or deleted since dispatch: end the sink so a streamed caller isn't left awaiting a dead turn.
        context.stream?.end();
        await consumeInbox(services, context.inboxIds ?? []);
        return;
    }
    // The day's budget is spent per wake, not per message: a burst the batcher folds into one turn costs one. Over it,
    // the batch is dropped and the run history says why.
    if (await overDailyCeiling(services, `listener:${id}`, LISTENER_DAILY_MAX, Date.now())) {
        context.stream?.end();
        await consumeInbox(services, context.inboxIds ?? []);
        await services.automations.recordRun(id, {
            at: Date.now(),
            outcome: "skipped",
            detail: `It reached today's limit of ${LISTENER_DAILY_MAX} wakes from messages; the rest of today's go unanswered.`,
        });
        return;
    }
    // Reuses the channel's live conversation, or starts fresh past the TTL, keyed like the Visitor chat's chat.
    const openedAt = Date.now();
    await fireOnThread(
        services,
        fresh,
        { key: context.thread, ttlMs: context.ttlMs, mint: () => mintConversationId(id, openedAt) },
        {
            payload,
            inboxIds: context.inboxIds ?? [],
            inputs: context.inputs ?? [],
            accepted: () => consumeInbox(services, context.inboxIds ?? []),
            // Queues rather than drops: the blocking run may be an approved wake or a restart's re-fire, not the batcher's.
            overlap: "queue",
            lane: context.lane,
            origin: context.origin,
            title: context.title,
            ...(context.stream !== undefined ? { stream: context.stream } : {}),
        },
        async (conversationId) => opened(conversationId),
    );
};

// Where a message came from, as the conversation it wakes records it and its answer finds its way back.
export const listenerOriginOf = (message: ListenerMessage, automationId: string): AgentOrigin => ({
    automationId,
    provider: message.provider,
    channelId: message.channelId,
    ...opt("threadId", message.thread),
    author: message.author.name,
});

// What one message brings to the thread it fires on, for one automation and the lane its sender resolved to.
const messageContext = (message: ListenerMessage, automationId: string, input: string, thread: string, lane: SenderLane, stream: TurnStream | undefined): MessageContext => ({
    inputs: [input],
    origin: listenerOriginOf(message, automationId),
    title: titleOf(message),
    thread,
    ttlMs: message.thread === undefined ? CHANNEL_SESSION_TTL_MS : THREAD_SESSION_TTL_MS,
    lane,
    ...opt("stream", stream),
});

// The message as an input from outside: recorded, held against the blocks, and read into the line its agent is given, less
// what blocked people said before it in the channel. Undefined for one a block stops.
const admittedInput = async (services: Services, message: ListenerMessage): Promise<{ readonly line: string; readonly input: string } | undefined> => {
    const declared = await declaredListener(services, message.provider);
    const input = messageInput(message, titleOf(message), declared, Date.now());
    if ((await services.blocks.arrive(input)) !== undefined) {
        return undefined;
    }
    if (message.history === undefined) {
        return { line: messageLine(message), input: input.id };
    }
    const heard: NonNullable<ListenerMessage["history"]> = [];
    for (const entry of message.history) {
        const author = historyAuthor(message.provider, declared, entry);
        // Newcomers kept out by the day are no reason to leave out what one of them said before.
        const block = author === undefined ? undefined : await services.blocks.stops([author]);
        if (block === undefined || block.kind === "newcomers") {
            heard.push(entry);
        }
    }
    return { line: messageLine({ ...message, history: heard }), input: input.id };
};

// The sender's own say over which automations may hear a message, asked after the trigger's filters admit it.
type Hears = (trigger: Extract<Trigger, { kind: "listener" }>) => boolean;

// The sender's lane on every automation that would take this message, by its own filters and then its sender rules, which
// decide last: a stranger in the wrong channel is still a stranger, but only the sender rules say so. `reached` says
// whether it got as far as any automation's sender rules, admitted or not: the roster records who tried.
const takersOf = async (
    services: Services,
    message: ListenerMessage,
    hears: Hears = () => true,
): Promise<{ readonly takers: readonly { readonly automation: AutomationRecord; readonly lane: SenderLane }[]; readonly reached: boolean }> => {
    const takers: { readonly automation: AutomationRecord; readonly lane: SenderLane }[] = [];
    let reached = false;
    for (const automation of await services.automations.list()) {
        // A message naming its automation (`automationId`, 2026-11-26: an intake's report, through that intake's door)
        // reaches that one alone, still held to its filters and sender rules below.
        if (
            !automation.enabled ||
            automation.trigger.kind !== "listener" ||
            (message.automationId !== undefined && message.automationId !== automation.id) ||
            !triggerAdmits(automation.trigger, message) ||
            !hears(automation.trigger)
        ) {
            continue;
        }
        reached = true;
        const lane = senderLane(automation, message.author);
        if (lane === undefined) {
            continue;
        }
        // Counted only for a message that would wake something: chatter the filters or the sender rules turn away
        // costs the sender nothing.
        if (overMinute(`${automation.id}:${message.provider}:${message.author.id}`, LISTENER_RATE_MAX, Date.now())) {
            services.logger.warn({ automation: automation.id, provider: message.provider, author: message.author.id }, "listener: sender over the minute's limit, message dropped");
            continue;
        }
        takers.push({ automation, lane });
    }
    return { takers, reached };
};

// Who tried, on the roster, and what an automation took, in the activity feed: the gateway sees every channel message, so
// only a matched one is logged.
const recordHeard = (services: Services, message: ListenerMessage, matched: readonly string[], reached: boolean): void => {
    if (reached) {
        void services.senders
            .record(message.provider, message.author, Date.now())
            .catch((error: unknown) => services.logger.warn({ err: error }, "senders roster write failed"));
    }
    if (matched.length > 0) {
        void services.activity
            .append({
                provider: message.provider,
                direction: "in",
                type: `${message.type}.received`,
                channelId: message.channelId,
                author: message.author.name,
                content: message.content,
                automationIds: [...matched],
                ...(message.extra !== undefined ? { extra: message.extra } : {}),
            })
            .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
    }
};

// Routes one event to every matching enabled listener automation's batcher. Matching re-reads automations so an edit,
// disable or delete is honored immediately; the fire re-reads once more at wake time.
export const dispatchListenerMessage = (
    services: Services,
    message: ListenerMessage,
    debounceMs = DEBOUNCE_MS,
    // Builds a live reply sink per matched automation; undefined or no return means the agent replies normally.
    makeStream?: (automationId: string) => TurnStream | undefined,
): Promise<string[]> => routeMessage(services, message, { debounceMs, makeStream, batch: (push) => push() });

// Several messages that say one thing (a pipeline that failed, and by that broke its branch), so one wake for each
// automation and thread they reach. Every one is recorded before any starts the debounce: sent one after the other, a
// machine that stalled for longer than that between two of them woke two agents for one event (2026-12-31).
export const dispatchListenerMessages = async (services: Services, messages: readonly ListenerMessage[], hears?: Hears, debounceMs = DEBOUNCE_MS): Promise<void> => {
    const pushes: (() => void)[] = [];
    try {
        for (const message of messages) {
            await routeMessage(services, message, { debounceMs, hears, batch: (push) => pushes.push(push) });
        }
    } finally {
        // What was recorded fires, whatever became of the messages after it.
        for (const push of pushes) {
            push();
        }
    }
};

interface Routing {
    readonly debounceMs: number;
    readonly makeStream?: ((automationId: string) => TurnStream | undefined) | undefined;
    readonly hears?: Hears | undefined;
    // Puts a recorded message into its batcher, now or once those that belong with it are recorded too.
    readonly batch: (push: () => void) => void;
}

const routeMessage = async (services: Services, message: ListenerMessage, { debounceMs, makeStream, hears, batch }: Routing): Promise<string[]> => {
    const { takers, reached } = await takersOf(services, message, hears);
    // What the woken agent reads and what the message is recorded as. Blocked: nobody is woken, whichever would have been.
    const given = takers.length === 0 ? undefined : await admittedInput(services, message);
    if (given === undefined) {
        recordHeard(services, message, [], reached);
        return [];
    }
    const { line, input } = given;
    const matched: string[] = [];
    for (const { automation, lane } of takers) {
        const key = threadKey(message.provider, automation.id, roomOf(message), lane.actsAs, lane.runAs);
        const context = messageContext(message, automation.id, input, key, lane, makeStream?.(automation.id));
        // Durable before the sender is answered: what waits in the debounce or behind a running fire survives a restart.
        const inboxId = randomUUID();
        const { stream: _live, ...saved } = context;
        await addListenerMessage(services, { id: inboxId, automationId: automation.id, line, context: { ...saved, inputs: [input] } });
        batch(() => pushListener(services, automation.id, message.provider, debounceMs, key, line, { ...context, inboxIds: [inboxId] }));
        matched.push(automation.id);
    }
    recordHeard(services, message, matched, reached);
    return matched;
};

/**
 * (2026-12-31) A message a person answers, on a source that keeps its conversations itself (a Visitor chat answered by its
 * owner): held to everything a message that wakes an agent is (the automation's filters and sender rules, the minute's
 * limit, the sandbox's blocks) and recorded as one, and nobody is woken. Answers the automations that took it.
 */
export const hearForPerson = async (services: Services, message: ListenerMessage): Promise<string[]> => {
    const { takers, reached } = await takersOf(services, message);
    const heard = takers.length > 0 && (await admittedInput(services, message)) !== undefined;
    const matched = heard ? takers.map(({ automation }) => automation.id) : [];
    recordHeard(services, message, matched, reached);
    return matched;
};

// Records a fatal source failure as an error run on each of the provider's listener automations, plus one activity
// event that /activity/status reads lastError from.
export const reportListenerFailure = async (services: Services, provider: ListenerMessage["provider"], detail: string): Promise<void> => {
    void services.activity
        .append({ provider, direction: "system", type: "gateway.login_failed", outcome: "error", error: detail })
        .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
    for (const automation of await services.automations.list()) {
        if (!automation.enabled || automation.trigger.kind !== "listener" || automation.trigger.provider !== provider) {
            continue;
        }
        await services.automations.recordRun(automation.id, { at: Date.now(), outcome: "error", detail });
    }
};

// A person in a channel stopping the turn that channel started (a Discord thread's Stop button). The gateway vouches for
// who pressed it; this decides whether they may, by the one rule that already says who the automation answers: its
// sender rules. Whoever it answers without the owner's release may stop it; anyone it holds or ignores may not, nor may
// a channel stop a conversation that did not come from it.

const NOT_FROM_HERE = "That conversation did not start in this channel, so it cannot be stopped from here.";
const NOT_ALLOWED = "Only someone the assistant answers without the owner's approval can stop it.";
const NOTHING_RUNNING = "Nothing is running in that conversation any more.";

export const stopChannelTurn = async (
    services: Pick<Services, "agents" | "automations" | "turns" | "activity" | "logger">,
    provider: string,
    stop: ListenerStop,
): Promise<ListenerStopAnswer> => {
    const origin = services.agents.entry(stop.conversationId)?.identity.origin;
    if (origin === undefined || origin.provider !== provider) {
        return { stopped: false, reason: NOT_FROM_HERE };
    }
    const automation = await services.automations.get(origin.automationId);
    const lane = automation === undefined ? undefined : senderLane(automation, stop.author);
    if (lane === undefined || lane.requireApproval) {
        return { stopped: false, reason: NOT_ALLOWED };
    }
    // A wake has no run to name (it was never attached to), so whatever runs in the conversation now is the one meant.
    const result = await services.turns.stop({ conversationId: stop.conversationId, live: true });
    if (!result.stopped) {
        return { stopped: false, reason: NOTHING_RUNNING };
    }
    void services.activity
        .append({
            provider,
            direction: "in",
            type: "turn.stopped",
            ...opt("channelId", origin.channelId),
            author: stop.author.name,
            conversationId: stop.conversationId,
            automationIds: [origin.automationId],
        })
        .catch((error: Error) => services.logger.warn({ err: error }, "activity append failed"));
    return { stopped: true };
};

// Into the thread's batcher, opening one when the thread has none.
const pushListener = (services: Services, id: string, provider: ListenerMessage["provider"], debounceMs: number, key: string, line: string, context: MessageContext): void => {
    const batchers = batchersOf.of(services);
    let batcher = batchers.get(key);
    if (batcher === undefined) {
        batcher = listenerBatcher(services, id, provider, debounceMs, key);
        batchers.set(key, batcher);
    }
    batcher.push(line, context);
};

// At boot (fire-resume.ts), after the journalled fires: every message still in the inbox goes back into its thread's
// batcher, in arrival order, and fires like a fresh one. The sender's live stream died with the daemon, so the answer
// goes where a held wake's does: the channel's thread, through its gateway.
export const resumeListenerInbox = async (services: Services, rows: readonly ListenerEntry[]): Promise<void> => {
    for (const entry of rows) {
        const { origin, thread, lane } = entry.context;
        const sink = channelAnswerSink(services, origin);
        pushListener(services, entry.automationId, origin.provider, DEBOUNCE_MS, thread, entry.line, {
            ...entry.context,
            inputs: entry.context.inputs ?? [],
            lane: { actsAs: lane.actsAs, ...opt("runAs", lane.runAs), requireApproval: lane.requireApproval },
            inboxIds: [entry.id],
            ...opt("stream", sink?.stream),
        });
    }
};
