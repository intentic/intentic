import { sessionFor } from "../../../conversations/registry/routing.js";
import { randomUUID } from "node:crypto";
import { keyedLock } from "@intentic/base/async";
import { type MessageReceipt, profileOf, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { MENTION_LIMIT } from "@intentic/sandbox-contract/text/mentions";
import { editorContextPointer } from "@intentic/sandbox-contract/events/prompt-origins";
import type { BeginRefusal, BeginTurn } from "../../../conversations/actor/conversation-decide.js";
import { type LiveRun, liveRunOf, turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { type Booking, holdOf, type QueuedItem, together, waitingOf } from "../../../conversations/actor/conversation-queue.js";
import { AFTER_RUNNING_TURN, goesFirst, heldBehindLimit, releaseHeldBy } from "../../../conversations/actor/queue-waits.js";
import { memoryRefused } from "../../../conversations/actor/next/conversation-next.js";
import { cardsParkedOn } from "../../../conversations/actor/parked-cards.js";
import { conversationProfile } from "../../../conversations/registry/agents-store.js";
import { onStandingPick } from "../../../conversations/registry/pick/standing-pick.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { StartedRun, Steer, TurnInput, TurnStarter, Unqueued, Unsaid, Unsteered } from "../../../seams/turn-starter.js";
import { askedRunner, openingRunner } from "../placement/runner-fit.js";
import { conversationIdentity, unpairedRunner } from "../placement/turn-placement.js";
import { recordConversationPrompt, recordPrompt } from "../../../sessions/search/transcript-search.js";
import { checkpointSteeredMessage } from "../../checkpoints/steer-checkpoints.js";
import { keepReceipts, receiptOf } from "./message-receipts.js";
import { steeredBy } from "../../context/speaker-note.js";
import { steerComposed } from "./turn-interactions.js";
import { NOT_STEERABLE, runnerOfConversation, steerOnRunner } from "./runner-steer.js";
import { bookingFor, bookingOfAsk, unbookable } from "./booking-ask.js";
import { bookContinuation, continueQueued } from "./continuation.js";
import { checkBookedPower } from "../../../hosts/power/host-power.js";
import { checkWslMemoryFor } from "../../../hosts/wsl-memory/wsl-memory.js";
import { queuedMessageOf, requestOf } from "./queued-message.js";
import { type Admitted, CarriedWords, wordsSaid } from "./unsent/carried-words.js";
import { forgetUnopened, unopened } from "./unsent/unopened.js";
import { HALTED_WORDS, haltOf, liftHalt } from "../../../conversations/actor/conversation-halt.js";
import { DELETING_WORDS } from "../../../conversations/actor/retire-hold.js";

// Every message to a conversation comes through here, whoever sends it: said into the live turn where that turn takes
// words, started as a turn of its own when nothing runs, and otherwise queued on the conversation's actor until one of
// those can happen. Answered with what became of it, which the same message id sent again gets back instead of a second
// delivery. One piece of work at a time per conversation, so a message, its resend and a drain never decide at once.

type Turn = TurnInput & { readonly conversationId: string };

// A person's words for the live turn, and the id that names them.
type PersonSteer = Omit<Steer, "voice" | "outside">;

// A local steer's answer as admission gives it: a turn that took no words is said why.
const steeredOr = (steered: boolean | { readonly invalid: string }): true | Unsteered => (steered === false ? NOT_STEERABLE : steered);

const ARCHIVED: Unsaid = { why: "the conversation is archived, and only a person's message reopens it" };
const HALTED: Unsaid = { why: HALTED_WORDS };
const DELETING: Unsaid = { why: DELETING_WORDS };

// A scheduled send booked: said in the log, and (2026-11-22) checked against the settings of the computer this sandbox
// runs on, which raises a card when it would sleep through the send (hosts/power/host-power.ts). Never waited for; a booking
// that waits on another conversation's work has no time to check.
const noteBooking = (daemon: Services, conversationId: string, booking: Booking): void => {
    daemon.logger.info({ conversationId, until: booking.until, after: booking.after?.conversationId }, "admission: a scheduled send is booked");
    void checkBookedPower(daemon, conversationId, booking);
};

// What a reschedule answers once the queue took it or did not; a new time is checked as a first booking is.
const rebooked = (daemon: Services, conversationId: string, booking: Booking, moved: boolean): "booked" | "missing" => {
    if (!moved) {
        return "missing";
    }
    void checkBookedPower(daemon, conversationId, booking);
    return "booked";
};

// Hands the words to the live turn wherever it runs: composed against this workspace for a local one, uncomposed to a
// runner's, whose paths resolve only in its own workspace.
const handOver = async (services: Services, conversationId: string, steer: PersonSteer): Promise<true | Unsteered> => {
    const runnerId = runnerOfConversation(services, conversationId);
    if (runnerId === undefined) {
        return steeredOr(await steerComposed(services, conversationId, { ...steer, voice: "person" }));
    }
    return steerOnRunner(services, runnerId, conversationId, { ...steer, voice: "person" });
};

/** A person's words into the live turn: drawn as their row, its rewind slot reserved, and filed for search. */
export const steerPerson = async (services: Services, conversationId: string, steer: PersonSteer): Promise<true | Unsteered> => {
    const handed = await handOver(services, conversationId, steer);
    if (handed !== true) {
        return handed;
    }
    // Pushed synchronously, after the turn took the words and before anything answers.
    turnRunOf(services.conversations, conversationId)?.push({
        kind: "steer",
        text: steer.text,
        sentAt: Date.now(),
        messageId: steer.messageId ?? randomUUID(),
        ...((steer.attachments ?? []).length > 0 ? { attachments: [...(steer.attachments ?? [])] } : {}),
        ...opt("editorContext", steer.editorContext === undefined ? undefined : editorContextPointer(steer.editorContext)),
    });
    // Reserves this steer's rewind slot in the same synchronous breath as the frame. The capture that fills it is not
    // waited for: under load its git queued for seconds, and the answer to the person's message with it. The settle
    // waits for it instead (steerCapturesSettled), so the slot is still filled before the turn takes it.
    void checkpointSteeredMessage(services, conversationId);
    // Indexed here, since the prompt index reads a session file once and would miss this.
    const sessionId = services.conversations.sessionIdOf(conversationId);
    recordConversationPrompt(conversationId, steer.text);
    if (sessionId !== undefined) {
        recordPrompt(sessionId, steer.text);
    }
    return true;
};

// A wake (a watch's report, a finished background job, a child's report, a land follow-up) continues the conversation as
// it runs when the wake goes out, never as it ran when the wake was armed or queued: the routing it captured then goes
// stale the moment the conversation moves, and replaying it would put the current session on an account, runtime or
// model nobody chose. Only who serves the turn is replaced; its role, placement, audience and job stay the wake's.
// The account is left unnamed: routingFor fills in the conversation's own, and a wake naming none is routed off that
// account where it can no longer serve (blocked-account.ts), as a person's next message is; naming it would pin it.
const onCurrentRouting = (services: Services, turn: Turn): Turn => {
    const entry = services.agents.entry(turn.conversationId);
    if (entry === undefined) {
        return turn;
    }
    const { agent: _agent, harness: _harness, account: _account, model: _model, effort: _effort, thinking: _thinking, fast: _fast, sessionId: asked, ...own } = turn;
    const { agent, harness, model, effort, thinking, fast } = conversationProfile(entry);
    const routed = { ...own, ...profileOf({ agent, harness, model, effort, thinking, fast }) };
    // The session is the conversation's own, decided on the routing it now has (sessionFor); the sender's is no say in it.
    return { ...routed, ...opt("sessionId", sessionFor(services, { ...routed, sessionId: asked })) };
};

/**
 * The opening a scheduled send writes for a conversation it opens: what that conversation's first turn would record at
 * its `begin` (stream-agent.ts, runConversationTurn), from the same request, so the card is on the board and the booking
 * survives a restart, and the turn that runs later finds its placement already decided. A runner nobody paired refuses
 * here as it would there, rather than at a moment nobody is watching.
 */
const openingOf = async (services: Services, turn: Turn): Promise<BeginTurn | Unsaid> => {
    const asked = askedRunner(withRuntimeDefaults(turn));
    return asked !== undefined && !(await services.runners.enrolled(asked)) ? { invalid: unpairedRunner(asked) } : openingAs(services, turn);
};

// That opening as the request names it, its runner taken at its word: for one checked just now, or for a turn starting now,
// which checks it itself.
const openingAs = (services: Services, turn: Turn): BeginTurn => {
    const routed = withRuntimeDefaults(turn);
    return conversationIdentity(routed, turn.conversationId, { isolated: askedRunner(routed) !== undefined || routed.isolated === true, runner: openingRunner(services, routed) });
};

// Whether the live turn takes words now: not being stopped, and not parked on a card, whose answer comes first.
const takesWords = (services: Services, conversationId: string): boolean => {
    const phase = services.conversations.state(conversationId)?.phase;
    return phase?.kind === "running" && phase.stopping === undefined && cardsParkedOn(services.conversations, conversationId) === 0;
};

// Said into the live turn: a person's through their own door (row, rewind slot, search), the sandbox's and an agent's
// through the one every wake takes, which frames them as the turn's own notice.
const steerItem = async (services: Services, item: Omit<QueuedItem, "revision">): Promise<true | Unsteered> => {
    const { conversationId, prompt, attachments, mentions, editorContext } = item.turn;
    const words: PersonSteer = { text: prompt, messageId: item.id, attachments, mentions, editorContext };
    if (item.voice === "person") {
        return steerPerson(services, conversationId, { ...words, by: await steeredBy(services, conversationId, item.speaker) });
    }
    const steer = { ...words, voice: item.voice, ...opt("outside", item.outside), ...opt("errand", item.turn.errand) };
    return steeredOr(await steerComposed(services, conversationId, steer));
};

// A person's turn as its sender asked for it, what it left unnamed on what a person picked for it (standing-pick.ts), but
// on the session the daemon decides (sessionFor), never one it was sent.
const personTurn = (services: Services, turn: Turn): Turn => {
    const picked = onStandingPick(turn, services.agents.entry(turn.conversationId));
    const { sessionId: _asked, ...rest } = picked;
    return { ...rest, ...opt("sessionId", sessionFor(services, picked)) };
};

// What opens the next turn: the first message waiting, but a Continue whose time has come goes ahead of the sandbox's and an
// agent's words that joined before it. A turn opened on those (a job's report held behind a spent window) would drop the
// Continue as moot and take the held turn's place; behind it, they are said into the turn it carries on.
const goesNext = (items: readonly QueuedItem[]): QueuedItem | undefined => {
    const first = items.find((item) => item.voice === "person");
    return first?.continues === true ? first : items[0];
};

// The turn a batch of waiting messages makes: the sandbox's alone on the session it continues; a person's words joined,
// their files together, on the newest sender's routing, which is the latest pick. Its opening row is the first message's.
const turnOf = (services: Services, batch: readonly QueuedItem[]): Turn => {
    const last = batch.at(-1) ?? batch[0];
    if (last === undefined || batch[0] === undefined) {
        throw new Error("a turn needs at least one message");
    }
    if (last.voice !== "person") {
        return onCurrentRouting(services, requestOf(last));
    }
    const { prompt: _p, attachments: _a, mentions: _m, editorContext: _e, messageId: _i, sessionId: asked, ...routing } = onStandingPick(requestOf(last), services.agents.entry(last.turn.conversationId));
    const attachments = batch.flatMap((item) => item.turn.attachments ?? []);
    const mentions = [...new Set(batch.flatMap((item) => item.turn.mentions ?? []))].filter((path) => !attachments.includes(path));
    const editorContext = batch.find((item) => item.turn.editorContext !== undefined)?.turn.editorContext;
    // Asked of any of them, the turn that answers them all starts fresh: a later message left the switch as it was found.
    const fresh = batch.some((item) => item.turn.startFresh === true) ? ({ startFresh: true } as const) : {};
    const whole = batch.some((item) => item.turn.carryWhole === true) ? ({ carryWhole: true } as const) : {};
    const session = sessionFor(services, { ...routing, ...fresh, sessionId: asked });
    return {
        ...routing,
        ...fresh,
        ...whole,
        prompt: batch
            .map((item) => item.turn.prompt)
            .filter((text) => text.length > 0)
            .join("\n\n"),
        messageId: batch[0].id,
        ...(attachments.length > 0 ? { attachments } : {}),
        // Guesses read out of the words, so a batch past the limit loses the last of them rather than the turn.
        ...(mentions.length > 0 ? { mentions: mentions.slice(0, MENTION_LIMIT) } : {}),
        ...opt("editorContext", editorContext),
        ...opt("sessionId", session),
    };
};

// Whether what the queue holds was turned away for memory, which its refusal said: a person who lets it go, by its press
// or by saying more, has been told what starting now risks, and is not asked again (TurnInput.pressed). Read before the
// change that ends the hold.
const toldOfMemory = (daemon: Pick<Services, "agents" | "conversations">, conversationId: string): true | undefined =>
    holdOf(daemon.conversations.queued(conversationId)) === "refused" && memoryRefused(daemon.agents.entry(conversationId)?.ending) ? true : undefined;

// The sandbox's words a conversation archived since they were queued: dropped, since only a person reopens it.
const dropArchived = (daemon: Services, conversationId: string, batch: readonly QueuedItem[]): void => {
    for (const item of batch) {
        daemon.conversations.send(conversationId, { kind: "queue-removed", id: item.id, revision: item.revision });
    }
    daemon.logger.info({ conversationId, messages: batch.length }, "admission: the conversation is archived, the sandbox's waiting words were dropped");
};

/**
 * Whether words of this voice go to a conversation a cancel stopped (conversations/actor/conversation-halt.ts): the sandbox's never,
 * since a wake of its own (a watch, a finished job, a child's report) would undo the cancel; a person's or an agent's
 * always, and they lift the cancel, since whoever writes to it means it to work again. True for one no cancel stopped.
 */
const passesHalt = (daemon: Services, conversationId: string, voice: QueuedItem["voice"]): boolean => {
    if (haltOf(daemon.conversations, conversationId) === undefined) {
        return true;
    }
    if (voice === "sandbox") {
        daemon.logger.info({ conversationId }, "admission: the conversation was stopped by a cancel, the sandbox's words go nowhere");
        return false;
    }
    liftHalt(daemon.conversations, conversationId);
    daemon.logger.info({ conversationId, voice }, "admission: words from a person or an agent lift the cancel that stopped the conversation");
    return true;
};

// The sandbox's words that joined the queue of a conversation a cancel has since stopped (while its turn was still being
// stopped): dropped before anything waiting goes, as an archived one's are. A person's or an agent's stay, and the turn
// they start lifts the cancel (children.ts liftHaltOnStart).
const dropHaltedWords = (daemon: Services, conversationId: string): void => {
    if (haltOf(daemon.conversations, conversationId) === undefined) {
        return;
    }
    const sandbox = daemon.conversations.queued(conversationId).items.filter((item) => item.voice === "sandbox");
    for (const item of sandbox) {
        daemon.conversations.send(conversationId, { kind: "queue-removed", id: item.id, revision: item.revision });
    }
    if (sandbox.length > 0) {
        daemon.logger.info({ conversationId, messages: sandbox.length }, "admission: the conversation was stopped by a cancel, the sandbox's waiting words were dropped");
    }
};

// `services` is read per call, since the port this serves is composed into the very object it reads.
export const createAdmission = (
    services: () => Services,
    start: TurnStarter["start"],
    carried = new CarriedWords(),
): Pick<TurnStarter, "say" | "steerIn" | "drain" | "unqueue" | "reword" | "release" | "reschedule" | "continueAt"> & Admitted => {
    // One piece of work per conversation at a time.
    const inTurn = keyedLock<string>();

    const kept = (conversationId: string, receipts: ReadonlyMap<string, MessageReceipt>): void => keepReceipts(services().conversations, conversationId, receipts);

    // Starts the turn a batch makes, a person's only if its words are; a person's is watched until it settles, since a
    // refusal at the door hands its words back to the queue rather than the sandbox holding the turn. The words go with it:
    // out of the queue where they waited in it, and on disk until the turn itself is (conversations/actor/decide/outgoing-decide.ts).
    const startWith = async (batch: readonly Omit<QueuedItem, "revision">[], turn: Turn): Promise<StartedRun | BeginRefusal> => {
        const person = batch[0]?.voice === "person";
        const opening = services().agents.entry(turn.conversationId) === undefined ? openingAs(services(), turn) : undefined;
        const started = await start(turn, { senderKeeps: person, words: { items: batch, ...opt("opening", opening) } });
        if (typeof started === "string") {
            return started;
        }
        const run = turnRunOf(services().conversations, turn.conversationId);
        if (person && run?.id === started.id && run !== undefined) {
            carried.carry(turn.conversationId, run, batch);
        }
        // (2026-11-26) A person is here: if the PC this sandbox runs on says its WSL VM is too big for it, the card goes up
        // in this conversation (hosts/wsl-memory/wsl-memory.ts). Never waited for.
        if (person) {
            void checkWslMemoryFor(services(), turn.conversationId);
        }
        return started;
    };

    // Whether anything waiting may go out now: a hold keeps it, and so does a recovery the daemon runs by itself or a rewind
    // restoring files, either of which goes first. A booked message is not waiting: it goes at its own time (turn-resume.ts).
    const held = (conversationId: string): boolean => {
        const daemon = services();
        const queue = daemon.conversations.queued(conversationId);
        return waitingOf(queue).length === 0 || holdOf(queue) !== undefined || goesFirst(daemon.conversations, conversationId);
    };

    // The next of the queue out: its head said into the live turn where that turn takes words, else one turn of what rides
    // together. Booked messages stay where they are, for their own time. Answers what it delivered, by message id;
    // undefined when nothing could go. `pressed`: a person let them go, told memory was short (toldOfMemory).
    const step = async (conversationId: string, pressed?: true): Promise<ReadonlyMap<string, MessageReceipt> | undefined> => {
        const daemon = services();
        const items = waitingOf(daemon.conversations.queued(conversationId));
        const head = daemon.conversations.turnInFlight(conversationId) ? items[0] : goesNext(items);
        const live = liveRunOf(daemon.conversations, conversationId);
        if (head === undefined) {
            return undefined;
        }
        // A continuation is a Continue, never words for a live turn: it starts its own turn, or waits (continuation.ts).
        if (head.continues === true) {
            return continueQueued(daemon, head);
        }
        if (daemon.conversations.turnInFlight(conversationId)) {
            if (!takesWords(daemon, conversationId) || (await steerItem(daemon, head)) !== true) {
                return undefined;
            }
            daemon.conversations.send(conversationId, { kind: "queue-taken", ids: [head.id] });
            return new Map([[head.id, carried.saidInto(conversationId, live, head)]]);
        }
        if (heldBehindLimit(daemon.conversations, conversationId, items.map((item) => item.voice))) {
            return undefined;
        }
        const batch = together(items);
        const person = batch[0]?.voice === "person";
        const started = (): Promise<StartedRun | BeginRefusal> => startWith(batch, { ...turnOf(daemon, batch), ...opt("pressed", pressed) });
        let run = await started();
        // A person's words reopen an archived conversation, as they did at the door they were sent through: one booked
        // for later was archived since (the aged sweep, an older editor), and its time is that person's say-so too.
        if (run === "archived" && person) {
            await daemon.agents.clearArchived([conversationId]);
            run = await started();
        }
        if (run === "archived") {
            // Never a person's words: they stay in the queue, for whoever opens the conversation to find.
            if (person) {
                daemon.logger.warn({ conversationId, messages: batch.length }, "admission: the conversation stays archived, a person's waiting words were kept");
                return undefined;
            }
            dropArchived(daemon, conversationId, batch);
            return new Map();
        }
        if (run === "busy") {
            return undefined;
        }
        daemon.conversations.send(conversationId, { kind: "queue-taken", ids: batch.map((item) => item.id) });
        const { id } = run;
        return new Map(batch.map((item) => [item.id, { delivered: "started", run: id }]));
    };

    // Everything of the queue that can go out now, by message id.
    const deliver = async (conversationId: string, pressed?: true): Promise<Map<string, MessageReceipt>> => {
        dropHaltedWords(services(), conversationId);
        const delivered = new Map<string, MessageReceipt>();
        while (!held(conversationId)) {
            const stepped = await step(conversationId, pressed);
            if (stepped === undefined) {
                break;
            }
            for (const [messageId, receipt] of stepped) {
                delivered.set(messageId, receipt);
            }
        }
        return delivered;
    };

    // The same for a queue just let go (`queue-released`, `queue-joined`), which no window was told of: what takes the words
    // out of it tells them where they went, and where nothing did they are told here that the words wait.
    const deliverLetGo = async (conversationId: string, pressed?: true): Promise<Map<string, MessageReceipt>> => {
        let went = false;
        try {
            const delivered = await deliver(conversationId, pressed);
            went = delivered.size > 0;
            return delivered;
        } finally {
            if (!went) {
                services().conversations.send(conversationId, { kind: "queue-told" });
            }
        }
    };

    // A message said into the live turn, when it takes words now; undefined when it has to wait.
    const intoLive = async (item: Omit<QueuedItem, "revision">, live: LiveRun | undefined): Promise<MessageReceipt | Unsaid | undefined> => {
        const daemon = services();
        if (!takesWords(daemon, item.turn.conversationId)) {
            return undefined;
        }
        const steered = await steerItem(daemon, item);
        if (steered === true) {
            return carried.saidInto(item.turn.conversationId, live, item);
        }
        return "invalid" in steered ? steered : undefined;
    };

    // Where a message goes when nothing waits ahead of it: into the live turn where it takes words, a turn of its own when
    // nothing runs; undefined when it has to wait, `Unsaid` when it can go nowhere.
    const deliverNow = async (item: Omit<QueuedItem, "revision">): Promise<MessageReceipt | Unsaid | undefined> => {
        const daemon = services();
        const { conversationId } = item.turn;
        if (goesFirst(daemon.conversations, conversationId)) {
            return undefined;
        }
        const live = liveRunOf(daemon.conversations, conversationId);
        if (daemon.conversations.turnInFlight(conversationId)) {
            return intoLive(item, live);
        }
        if (heldBehindLimit(daemon.conversations, conversationId, [item.voice])) {
            return undefined;
        }
        // Its own turn, as its sender asked for it, on the session the daemon says it continues; a wake on the routing
        // the conversation has now.
        const request = requestOf(item);
        const run = await startWith([item], item.voice === "person" ? personTurn(daemon, request) : onCurrentRouting(daemon, request));
        if (run === "archived") {
            return daemon.conversations.deleting(conversationId) ? DELETING : ARCHIVED;
        }
        if (run === "busy") {
            return undefined;
        }
        // Its sender lets go of its copy at this answer, so the message is on disk before it is given (2026-12-29).
        await run.stored;
        return { delivered: "started", run: run.id };
    };

    // A message nothing waits ahead of goes straight where it can; any other joins the queue, which then lets out what it
    // can, this message among it or not. The sandbox's words for an archived conversation join nothing.
    const admit = async (item: Omit<QueuedItem, "revision">): Promise<MessageReceipt | Unsaid> => {
        const { conversationId } = item.turn;
        if (services().conversations.archived(conversationId)) {
            services().logger.info({ conversationId, voice: item.voice }, "admission: the conversation is archived, the sandbox's words go nowhere");
            return ARCHIVED;
        }
        if (!passesHalt(services(), conversationId, item.voice)) {
            return HALTED;
        }
        // Only a booked message waiting is nothing ahead of this one: it goes at its own time, and this one now.
        const queue = services().conversations.queued(conversationId);
        const now = waitingOf(queue).length === 0 && holdOf(queue) === undefined ? await deliverNow(item) : undefined;
        if (now !== undefined) {
            return now;
        }
        // Only a person's words let a hold go (conversation-queue.ts joined).
        const pressed = item.voice === "person" ? toldOfMemory(services(), conversationId) : undefined;
        services().conversations.send(conversationId, { kind: "queue-joined", item });
        const delivered = await deliverLetGo(conversationId, pressed);
        kept(conversationId, delivered);
        return delivered.get(item.id) ?? { delivered: "queued" };
    };

    // What became of this message the first time, when the conversation already took one under its id.
    const duplicate = async (conversationId: string, messageId: string | undefined): Promise<MessageReceipt | undefined> => {
        const earlier = messageId === undefined ? undefined : await receiptOf(services(), conversationId, messageId);
        return earlier === undefined ? undefined : { ...earlier, duplicate: true };
    };

    // Books the message by its own booking, every other waiting message left as it was, opening the conversation's entry
    // when this message is the first it gets, so the card and the queue are on record from the press.
    const book = async (item: Omit<QueuedItem, "revision">, booking: Booking): Promise<MessageReceipt | Unsaid> => {
        const daemon = services();
        const { conversationId } = item.turn;
        const opening = daemon.agents.entry(conversationId) === undefined ? await openingOf(daemon, requestOf(item)) : undefined;
        if (opening !== undefined && !("conversationId" in opening)) {
            return opening;
        }
        await daemon.conversations.send(conversationId, { kind: "queue-scheduled", item, booking, ...opt("opening", opening) }).settled;
        const booked: MessageReceipt = { delivered: "queued" };
        kept(conversationId, new Map([[item.id, booked]]));
        noteBooking(daemon, conversationId, booking);
        return booked;
    };

    return {
        say: (said) =>
            inTurn(said.turn.conversationId, async () => {
                const { conversationId, messageId } = said.turn;
                const earlier = await duplicate(conversationId, messageId);
                if (earlier !== undefined) {
                    return earlier;
                }
                // Queued or booked, the words would go with the conversation.
                if (services().conversations.deleting(conversationId)) {
                    return DELETING;
                }
                const item = queuedMessageOf(said);
                // A scheduled send is booked, not delivered: it waits in the queue, where every window draws it as
                // scheduled, and the resume pass lets it go when what it waits for comes (turn-resume.ts, releaseBooked).
                const booking = bookingFor(services(), said, Date.now());
                if (unbookable(booking)) {
                    return booking;
                }
                if (booking !== undefined) {
                    return book(item, booking);
                }
                const receipt = await admit(item);
                if ("delivered" in receipt) {
                    kept(conversationId, new Map([[item.id, receipt]]));
                }
                return receipt;
            }),
        steerIn: (conversationId, { speaker, ...steer }) =>
            inTurn(conversationId, async () => {
                const earlier = await duplicate(conversationId, steer.messageId);
                if (earlier !== undefined) {
                    return earlier;
                }
                const daemon = services();
                const live = liveRunOf(daemon.conversations, conversationId);
                const steered = await steerPerson(daemon, conversationId, steer);
                if (steered !== true) {
                    return steered;
                }
                const receipt = carried.saidInto(conversationId, live, wordsSaid(daemon, conversationId, { ...steer, voice: "person", speaker }));
                if (steer.messageId !== undefined) {
                    kept(conversationId, new Map([[steer.messageId, receipt]]));
                }
                return receipt;
            }),
        carries: (conversationId, run) => carried.idsOf(conversationId, run),
        returned: (conversationId) => inTurn(conversationId, async () => carried.handBack(services(), conversationId)),
        drain: (conversationId, letGo) => {
            // At the call rather than behind the lock: a press made meanwhile is a person's newer word on the same messages.
            if (letGo !== undefined) {
                services().conversations.send(conversationId, { kind: "queue-released", ...opt("routing", letGo.routing), ...opt("ids", letGo.ids) });
            }
            return inTurn(conversationId, async () => {
                carried.handBack(services(), conversationId);
                kept(conversationId, await (letGo === undefined ? deliver : deliverLetGo)(conversationId));
            });
        },
        // The message taken back, and with it the conversation it opened when nothing else is in it: the card goes in every
        // window, and its words are the taker's to put back in the composer they came from. Under the conversation's own
        // lock, so no message sent meanwhile can land in a conversation on its way out.
        unqueue: ({ conversationId, id, revision }) =>
            inTurn(conversationId, async (): Promise<Unqueued> => {
                const daemon = services();
                const removed = daemon.conversations.send(conversationId, { kind: "queue-removed", id, revision });
                if (removed.reply !== "done") {
                    return removed.reply;
                }
                // Its write first, so the entry the forget removes is not written back behind it.
                await removed.settled;
                const entry = await unopened(daemon, conversationId);
                if (entry === undefined) {
                    return "done";
                }
                const left = daemon.conversations.queued(conversationId);
                if (!(await forgetUnopened(daemon, entry))) {
                    return "done";
                }
                daemon.logger.info({ conversationId }, "admission: the message that opened the conversation was taken back, and the conversation with it");
                return { unopened: left };
            }),
        reword: ({ conversationId, id, revision, text }) =>
            inTurn(conversationId, async () => services().conversations.send(conversationId, { kind: "queue-edited", id, revision, text }).reply),
        // The hold let go, with the bookings of the messages named (every one's when none are), and what can go goes.
        release: ({ conversationId, routing, ids }) =>
            inTurn(conversationId, async () => {
                const daemon = services();
                const pressed = toldOfMemory(daemon, conversationId);
                daemon.conversations.send(conversationId, { kind: "queue-released", ...opt("routing", routing), ...opt("ids", ids) });
                const delivered = await deliverLetGo(conversationId, pressed);
                kept(conversationId, delivered);
                const run = [...delivered.values()].find((receipt) => receipt.delivered === "started")?.run;
                const why = run === undefined ? releaseHeldBy(daemon.conversations, conversationId) : undefined;
                if (why !== undefined) {
                    const waiting = waitingOf(daemon.conversations.queued(conversationId)).length;
                    daemon.logger.info({ conversationId, waiting, delivered: delivered.size, why }, `resume held: ${why}`);
                }
                // Said back to the press too, which otherwise answers a held queue with nothing and reads as broken.
                return { ...opt("run", run), ...opt("reason", why === AFTER_RUNNING_TURN ? undefined : why) };
            }),
        // What waits, booked anew (only the messages named, when any are): held by whatever held it before or by nothing
        // (messages behind a running turn), it now waits for this. Nothing left to wait for lets it go now, as a release
        // would. A message named that no longer waits is missing, and nothing is re-timed in its place.
        reschedule: ({ conversationId, sendAt, sendAfter, sendAtReopen, sendAfterTurn, ids }) =>
            inTurn(conversationId, async () => {
                const daemon = services();
                const { items } = daemon.conversations.queued(conversationId);
                if (items.length === 0 || (ids !== undefined && !ids.every((id) => items.some((item) => item.id === id)))) {
                    return "missing";
                }
                // A reopen is waited out where the words go: the newest person's among them, whose routing their turn takes.
                const routedBy = items.findLast((item) => item.voice === "person" && (ids === undefined || ids.includes(item.id)))?.turn;
                const ask = { conversationId, sendAt, sendAfter, sendAtReopen, sendAfterTurn, agent: routedBy?.agent, account: routedBy?.account };
                const booking = bookingOfAsk(daemon, ask, Date.now());
                if (unbookable(booking)) {
                    return { invalid: "invalid" in booking ? booking.invalid : booking.why };
                }
                if (booking === undefined) {
                    daemon.conversations.send(conversationId, { kind: "queue-released", ...opt("ids", ids) });
                    kept(conversationId, await deliverLetGo(conversationId));
                    return "released";
                }
                return rebooked(daemon, conversationId, booking, daemon.conversations.send(conversationId, { kind: "queue-rescheduled", booking, ...opt("ids", ids) }).reply);
            }),
        // A Continue booked for later, a continuation in the queue (continuation.ts), under the conversation's own lock.
        continueAt: (ask) => inTurn(ask.conversationId, async () => bookContinuation(services(), ask)),
    };
};
