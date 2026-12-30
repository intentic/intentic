import { Latest, sleep, within } from "@intentic/base/async";
import type { ConversationQueue, EditorContext, MessageReceipt, PermissionMode, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { deriveTitle } from "@intentic/sandbox-contract/text/title";
import { errandOfPrompt } from "@intentic/sandbox-contract/events/errands";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { TurnErrand } from "@intentic/sandbox-contract/schemas/speaker";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, ref, shallowRef } from "vue";
import { uuid } from "../../../lib/uuid";
import { orRefusal, SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { type ProcedureInput, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { awayAt, whenAnswering } from "../../../client/sandbox/wake/sandboxAway";
import { postTurn } from "./turnPost";
import type { OutboxEntry } from "./sendOutbox";
import { TurnOutbox, unsentOf } from "./turnOutbox";
import { messageRequestBody } from "../run/messageRequest";
import type { AgentStatusEntry, FileDraftView, PageDraftView } from "./turnLiveState";
import { bookContinue, carryOf, heardQueue, heldRouting, repeatsNudge, withBooked } from "./queueCalls";
import { footOf } from "./waiting/chatFoot";
import { type SentWords, WordsInFlight } from "./waiting/wordsInFlight";
import { TakeBack } from "./unsent/takeBack";
import { TurnMove } from "./unsent/turnMove";
import { accountIntent, type SessionRef, type TurnSettings, turnRequestBody } from "../run/turnRequest";
import { LeavingWords } from "../drafts/leavingWords";
import type { TurnBooking } from "../drafts/sendLater";
import { heldBy, holdOfQueue, perMessage, unbookedOf, withoutMessage } from "../drafts/bookings";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import type { ContinueOptions, PressedOn } from "../endings/pickUp";
import { type AttachHead, type FollowEnd, followRun, type RunRenderer, type SentMessage, type TurnContext } from "../../../client/sandbox/streams/turnStream";
import { noteTurnCompleted, track } from "../../../app/analytics";
import { invalidateAgentTranscript } from "../transcript/agentTranscript";
import { type ChatAttachment, continuationFor, sentBubble } from "../transcript/transcript";
import { refusalWords } from "../transcript/sandboxNotice";
import type { TurnHost } from "./turnHost";
import { followSteered, type Heard } from "./steeredWords";
import { moveHeldTurn, takenAsItOpens } from "../endings/heldMove";
import { accepted, advance, departureOf, IDLE, phaseEnding, type RunEvent, type RunPhase, type TurnEnding } from "./runPhase";

// One conversation's runs, as this window drives them: a message is sent (opened, then taken at the daemon's ack),
// followed while it streams or waits on a card, and settled, stopped or abandoned; a turn this window never opened is
// attached to by its run. Where a run stands is one value (runPhase.ts). What waits for the next turn is the daemon's
// queue, the same for every window (Conversation.queue); nothing here holds words of its own.

// A turn this window has opened and not yet handed to the daemon: its drawn bubble, its abort, and the session this
// window held when it opened, which the account intent and a history-menu resume are read against.
interface OpenedTurn {
    readonly bubble: number;
    readonly controller: AbortController;
    readonly session: SessionRef | undefined;
}

// What opens a turn beyond its words: an errand's words not written yet, or the file the person was looking at.
type OpeningHow = { readonly composing?: boolean; readonly editorContext?: EditorContext | undefined };

// How long after a turn ends this window looks for the one its conversation's queue starts behind it, from a sandbox
// too old to wait for that run itself (attach `after`): the daemon starts it once the ended turn's record is written, a
// moment after the stream closes.
const FOLLOW_ATTEMPTS = 3;
const FOLLOW_MS = 400;

// How long a message sent after a Stop waits for the ended turn's stream to close, once the daemon has let the
// conversation go. It closes a moment after; the bound only keeps a stream that never does from swallowing the words.
const ENDING_CLOSE_MS = 5_000;

export class TurnClient {
    // Where this window's run stands; moved only by `advance`, and every other fact about the run is read off it.
    readonly phase = shallowRef<RunPhase>(IDLE);
    // A turn is live in this window: opened or attached, and not yet settled.
    readonly streaming = computed(() => this.phase.value.kind !== `idle`);
    // The run followed here, once named: unmirrored until it settles, as is one whose stream endTurn saw cut (TranscriptView).
    readonly liveRun = computed(() => (this.phase.value.kind === `running` ? this.phase.value.run : undefined));
    // A Continue press is acknowledged before resume/run answers and a stream becomes visible.
    readonly continuing = ref(false);
    // Whether the last turn this window followed was stopped or failed rather than running to its own end.
    readonly cutShort = ref(false);
    // Start of the in-flight turn (ms), for the card's elapsed readout; undefined while idle.
    readonly turnStartedAt = computed(() => (this.phase.value.kind === `idle` ? undefined : this.phase.value.startedAt));
    // Whether that start is the sandbox's own stamp (a run attached to) rather than this browser's (one it opened): an
    // elapsed count then runs against the sandbox's clock, `sandboxNow()`, or a clock that is off shows it as time.
    readonly turnOnSandboxClock = computed(() => this.phase.value.kind === `running` && this.phase.value.clock === `sandbox`);
    // Posture the running turn is actually in (the agent's own mode frames); display-only, cleared at each send.
    readonly liveMode = ref<PermissionMode | undefined>();
    // Harness retrying inside the live turn; nothing has failed. Cleared once the turn produces anything or settles.
    readonly providerRetry = ref<Extract<TurnFact, { kind: `provider_retry` }> | undefined>();
    // Why the last words sent here were turned away unsent, until this conversation sends again: said by the chat they were
    // written in too, where one press sent them to several (severalStarts.ts).
    readonly refused = ref<string | undefined>();
    // What the runtime's own extensions show while this turn runs (agent_status facts), by key, in the order first set.
    // Live state, not transcript: gone once the turn settles, whatever the last frame said.
    readonly agentStatus = shallowRef<ReadonlyMap<string, AgentStatusEntry>>(new Map());
    // Pages the agent is writing right now (page_draft facts), by the call writing each, for the column's foot to draw
    // as they stream in. Live state too: a draft goes when its page lands, and every one with the turn.
    readonly pageDrafts = shallowRef<ReadonlyMap<string, PageDraftView>>(new Map());
    // Files the agent is writing right now (file_draft facts), by the call writing each, for a viewer open on one to
    // draw as they stream in (models/workspace/files/fileDrafts.ts finds them by file). Live state too: a draft goes
    // when its call settles, and every one with the turn.
    readonly fileDrafts = shallowRef<ReadonlyMap<string, FileDraftView>>(new Map());

    // A person ended the live turn (Stop, or a card waved away) and it is unwinding: set in the press's own frame, long
    // before the stream closes, and published with the tab (TabFacts.ending) so the board's card and this chat say the
    // same thing from that frame on. Undefined for a turn nobody ended, and once the turn has settled.
    readonly ending = computed<TurnEnding | undefined>(() => phaseEnding(this.phase.value));

    // Whether the model is actually generating, narrower than `streaming`: a parked card is streaming but not this, and
    // neither is a turn somebody ended that is only unwinding.
    readonly generating = computed(
        () => this.streaming.value && this.ending.value === undefined && !this.host.transcript.awaitingDecision.value,
    );

    // Nothing of the live turn has gone to its provider, or nothing ever will (it was called back): a stop spends nothing,
    // and a pick waits for no turn.
    readonly unspent = computed(() => [`waiting`, `calledBack`].includes(departureOf(this.phase.value) ?? ``));

    // Words between places (waiting/wordsInFlight.ts): sent and drawn nowhere else yet, or turned away at the door and not
    // yet back in the sandbox's queue.
    readonly inFlight: WordsInFlight;

    // The conversation's queue as this window shows it: with the words on their way back to it, less a message whose words
    // are already in the composer again, and one being moved to another pick, which the transcript still draws.
    readonly shownQueue = computed(() => withoutMessage(withoutMessage(this.inFlight.queue.value, this.back.takingBack.value), this.moves.carrying.value));

    // What stands below the turns, in the order it goes (waiting/chatFoot.ts). A first try that arrived and lost only its
    // answer is drawn by its turn already, so the copy still waiting to go is not drawn beside it.
    readonly foot = computed(() => {
        const waiting = this.outbox.entries.value;
        const outbox = waiting.length === 0 ? waiting : waiting.filter(({ messageId }) => !this.host.transcript.prompts.value.includes(messageId));
        return footOf({ queue: this.shownQueue.value, sent: this.inFlight.sent.value, outbox });
    });

    // Words coming back to the composer, a waiting message's or a called-back turn's (unsent/takeBack.ts), and the turn
    // moved to another account or model before it was sent (unsent/turnMove.ts).
    readonly back: TakeBack;
    readonly moves: TurnMove;

    // Resolves once the daemon's detached run has settled after a Stop; else the next send could race its cleanup.
    private stopping: Promise<void> | undefined;

    // The id of the message this window's open turn carries, minted per send: what a Stop names before an ack names the
    // run, and what the daemon recognises the same send by.
    private message: string | undefined;

    // A Stop the daemon could not act on yet, the message not yet a turn there: carried out at the ack, which names it.
    private stopOnAck = false;

    // Whoever waits for the live turn to settle (afterEnding), told by endTurn.
    private settleWaiters: (() => void)[] = [];

    // The composer's words as they leave, and as they come back where the daemon never took them (leavingWords.ts).
    private readonly words: LeavingWords;

    // In-flight reattach probes (see reattach), every one aborted by a send so none races the same run. A set, not one
    // slot: two probes can be in flight at once (a hydration and a press's follow), and a single slot overwritten by
    // the second, then cleared by the first one's `finally`, left a probe nothing could abort.
    private readonly probes = new Set<AbortController>();

    // The look for the turn a queue starts behind one that ended (followQueued): a newer ending supersedes it, and a
    // closed tab ends its waits rather than letting it attach a stream after the tab has gone.
    private readonly queuedFollow = new Latest();

    // Tool ids this turn has already drawn, so a card's first arrival can be told from its updates; cleared per turn.
    private liveTools = new Set<string>();

    // The last run this window followed to its end: a read of the record still naming it live (an answer that left
    // before the run ended) is no reason to attach to it again.
    private ended: string | undefined;

    // Words this window could not hand to the sandbox, waiting to go again (turnOutbox.ts); what each answer means is
    // `answered`'s, below.
    readonly outbox: TurnOutbox;

    // The way on the person just picked for a held turn, while the sandbox is still being told (chooseHandoff): a press in
    // that moment goes by it, not by the card that has yet to say it.
    private handoffAsked: HandoffMode | undefined;

    constructor(private readonly host: TurnHost) {
        this.words = new LeavingWords(host);
        this.inFlight = new WordsInFlight({
            queue: host.queue,
            // Read when used: the conversation makes its transcript after its turn client.
            get prompts() {
                return host.transcript.prompts;
            },
            streaming: this.streaming,
            away: () => this.away,
        });
        this.back = new TakeBack(host, this.words, this.inFlight);
        this.moves = new TurnMove(
            host,
            (settings) => {
                this.ranOn(settings);
                host.selection.apply({ kind: `moved` });
            },
            () => host.selection.teller.tell(host.selection.state.value.pickedAccount),
        );
        this.outbox = new TurnOutbox({
            // After a Stop still unwinding, which was pressed first: said into the turn it ends, the words would be queued behind it.
            post: async (body, signal) => {
                await this.afterEnding();
                signal.throwIfAborted();
                return this.post(body, signal);
            },
            answered: (entry, receipt) => this.answered(entry, receipt),
            giveBack: (sent, messageId) => this.words.giveBack(sent, messageId),
        });
    }

    // Whether this turn is drawing this tool card for the first time; records it, so an update later answers no.
    firstSight(toolId: string): boolean {
        if (this.liveTools.has(toolId)) {
            return false;
        }
        this.liveTools.add(toolId);
        return true;
    }

    // Resolves once the turn ends, with whether the daemon ever took it.
    async send(prompt: string, settings: TurnSettings, attachments: readonly ChatAttachment[] = [], editorContext?: EditorContext): Promise<boolean> {
        const text = prompt.trim();
        if (text.length === 0 && attachments.length === 0) {
            return false;
        }
        // Stop makes the turn read as over before the daemon finishes unwinding; a direct send joins that boundary too.
        if (this.unwinding) {
            await this.afterEnding();
        }
        if (this.streaming.value) {
            return false;
        }
        let took = false;
        await this.deliverTurn(this.openTurn(text, attachments, settings, { editorContext }), text, attachments, settings, editorContext, (taken) => {
            took = taken;
        });
        return took;
    }

    // The composer's one send path, whatever the conversation is doing: the daemon starts a turn with the words, says them
    // into the running one where it takes words, or queues them for the next, where every window sees them. An empty send
    // lets the conversation's held queue go.
    async say(text: string, attachments: readonly ChatAttachment[] = [], editorContext?: EditorContext): Promise<void> {
        const trimmed = text.trim();
        this.host.peek.value = false;
        if (trimmed.length === 0 && attachments.length === 0) {
            await this.resume();
            return;
        }
        // The chat a taken-back message left behind opens afresh with these words: the old conversation is no longer leaving.
        if (!this.host.registered.value) {
            this.back.takingBack.value = undefined;
        }
        const queue = this.host.queue.value;
        if (repeatsNudge({ text: trimmed, attachments }, queue?.items.at(-1))) {
            // The same nudge pressed again lets a held queue go rather than saying it twice.
            if (holdOfQueue(queue) !== undefined) {
                await this.resume();
            }
            return;
        }
        // Drawn as sending until something else draws them: the wait for an ended turn below, or the send itself.
        const sending = this.inFlight.begin(trimmed, attachments.map((file) => file.path));
        // Words typed after a Stop are the next turn's, not the ended one's: said into it, the daemon would queue them
        // behind the stop, which holds its queue. A Stop the sandbox is not there to hear can take as long as it is away,
        // so the words wait for it in the outbox, which a reload does not lose, rather than here.
        const behindStop = this.unwinding && this.away;
        if (this.unwinding && !behindStop) {
            await this.afterEnding();
        }
        // Earlier words still wait to go out: these go behind them, in the order they were written, never ahead.
        if (behindStop || this.outbox.entries.value.length > 0) {
            this.inFlight.end(sending.key);
            this.nameAfter(trimmed, attachments);
            const sent = { text: trimmed, attachments, way: this.words.takeWay() };
            // The copy a fork's first message asks for is made once, so every one waiting may name it.
            const forkOf = this.host.pendingForkOf.value;
            this.outbox.keep(unsentOf(messageRequestBody(this.host, { ...sent, messageId: this.words.idFor(trimmed), editorContext }, { forkOf }), sent, sending.sentAt));
            if (!this.away) {
                await this.outbox.flush();
            }
            return;
        }
        if (this.streaming.value) {
            await this.sayInto(trimmed, attachments, editorContext, undefined, sending);
            return;
        }
        // The turn's own bubble draws them from here, in the same frame.
        this.inFlight.end(sending.key);
        const settings = this.host.selection.turnSettings();
        await this.deliverTurn(this.openTurn(trimmed, attachments, settings, { editorContext }), trimmed, attachments, settings, editorContext);
    }

    /**
     * A scheduled send: the words wait in the conversation's queue until the booking's moment (a time the reader chose, a
     * spent allowance's reopen, another agent's work landing), drawn there as scheduled in every window, and nothing
     * starts or reaches the provider before then. Nothing is drawn here either: no bubble, no working line, since no turn
     * opens. A chat the daemon has no record of yet is opened on the board by the booking itself, and a turn live here
     * goes on undisturbed. Only a sandbox from before either (no `agent.queueSchedule`) takes them the ordinary way.
     */
    async schedule(text: string, booking: TurnBooking, attachments: readonly ChatAttachment[] = [], editorContext?: EditorContext): Promise<void> {
        const trimmed = text.trim();
        this.host.peek.value = false;
        if (trimmed.length === 0 && attachments.length === 0) {
            return;
        }
        if (!supportsRoute(`agent.queueSchedule`) && (!this.host.registered.value || this.streaming.value || this.unwinding)) {
            await this.say(trimmed, attachments, editorContext);
            return;
        }
        // Not while the sandbox is away: the booking waits in the outbox, as in `say`.
        if (this.unwinding && !this.away) {
            await this.afterEnding();
        }
        this.nameAfter(trimmed, attachments);
        await this.sayInto(trimmed, attachments, editorContext, booking);
    }

    /**
     * Books what waits in the conversation's queue for another moment, whatever held it: what the held messages' Change
     * does, for the messages it names. Refused when nothing waits any more or the agent to wait for cannot land, which the
     * error line says. The ids go only to a sandbox that books each message on its own (bookings.ts): an older one would
     * re-time the whole queue whatever it was sent, as it always did.
     */
    async reschedule(booking: TurnBooking, ids?: readonly string[]): Promise<boolean> {
        const { host } = this;
        host.error.value = null;
        const returned = this.inFlight.returned();
        if (returned !== undefined) {
            await returned;
        }
        const named = ids !== undefined && perMessage(host.queue.value) ? { ids: [...ids] } : {};
        const waited = this.waitingWords();
        const left = await orRefusal(
            sandboxRpc.agent.queueSchedule({ conversationId: host.conversationId, ...booking, ...named }, { context: { at: host.box.value } }),
        );
        const heard = heardQueue(host, left);
        // What it waited for had already come, so it went out as a turn: this window follows it.
        if (heard && !(left instanceof SandboxHttpError) && left.items.length === 0) {
            this.wentOut(waited);
            await this.reattach();
        }
        return heard;
    }

    /**
     * A Continue booked for later, never words (queueCalls.ts, bookContinue), on the pick the composer holds, as a press
     * now re-runs on it: the reopen it waits for is that pick's. Booked on the daemon's record instead, a chat moved off a
     * key whose credit had run out waited for the Claude sign-in's reopen, then would have gone on the spent key (2026-11-07).
     */
    scheduleContinue = (booking: TurnBooking): Promise<boolean> =>
        bookContinue(this.host, booking, heldRouting(this.host.selection.turnSettings(), this.host.session.value, {}), () => this.reattach());

    // An app errand whose words need a read first: the turn opens at the call, its row and the working line drawn, and
    // `compose` fills it in (undefined: no turn after all). Resolves with whether the daemon took it, not at its end.
    async startErrand(opening: string, compose: (signal: AbortSignal) => Promise<string | undefined>): Promise<boolean> {
        this.host.peek.value = false;
        if (this.unwinding) {
            await this.afterEnding();
        }
        // A turn already live here can't have a second opened beside it: the words go the way any message would.
        if (this.streaming.value) {
            const prompt = await compose(new AbortController().signal);
            if (prompt === undefined) {
                return false;
            }
            void this.say(prompt);
            return true;
        }
        const settings = this.host.selection.turnSettings();
        const opened = this.openTurn(opening, [], settings, { composing: true });
        const composed = compose(opened.controller.signal);
        // A read abandoned by a Stop may still fail later, and nobody is left to hear it.
        composed.catch(() => undefined);
        // A Stop ends the turn in the frame it was pressed, whether or not the read it interrupts honours the abort.
        const stopped = new Promise<undefined>((settle) =>
            opened.controller.signal.addEventListener(`abort`, () => settle(undefined), { once: true }),
        );
        let prompt: string | undefined;
        try {
            prompt = await Promise.race([composed, stopped]);
        } catch (error) {
            // A Stop or a closed tab aborted the read: nothing was sent, so nothing is reported either.
            if (!opened.controller.signal.aborted) {
                this.takeBack(opened);
                throw error;
            }
        }
        if (prompt === undefined || opened.controller.signal.aborted) {
            this.takeBack(opened);
            return false;
        }
        this.move({ kind: `composed` });
        this.host.transcript.reword(opened.bubble, prompt);
        const words = prompt;
        return new Promise<boolean>((taken) => {
            // The contract's own recogniser names the errand these words are, so the row says so whatever it reads later.
            void this.deliverTurn(opened, words, [], settings, undefined, taken, errandOfPrompt(words));
        });
    }

    // Ends a turn this window opened before any of it left: its bubble goes.
    private takeBack(opened: OpenedTurn): void {
        this.host.transcript.dropLocal(opened.bubble);
        this.host.selection.neverTaken();
        this.endTurn();
    }

    // What a turn does before its words leave, in the order a send always did it; the bubble and the working line draw
    // here, so whatever follows may be a wait. An errand opens `composing`, its words not written yet.
    private openTurn(text: string, attachments: readonly ChatAttachment[], settings: TurnSettings, how: OpeningHow = {}): OpenedTurn {
        // A pending attach must not race this send's stream.
        this.abortProbes();
        // Whether the turn goes on in this session is the daemon's to say (routing.ts); a new session it names on the
        // session frame is what cuts the segment here (turnFacts.ts).
        const session = this.host.session.value;
        this.host.selection.apply({ kind: `sent`, account: settings.account });
        // The user's bubble, drawn now so the send reads as sent, replaced once the daemon's row arrives, same id.
        const bubble = this.host.transcript.append(sentBubble(text, attachments, how.editorContext));
        // This turn starts from the user's pick; the previous turn's live posture is history by the time this runs.
        this.liveMode.value = undefined;
        const controller = new AbortController();
        this.beginTurn({ kind: `open`, composing: how.composing === true, controller, startedAt: Date.now() });
        return { bubble, controller, session };
    }

    // First message of a fresh conversation names it, free; an attachment-only send is named after the files.
    private nameAfter(text: string, attachments: readonly ChatAttachment[]): void {
        if (this.host.title.value === null) {
            this.host.title.value = deriveTitle(text.length > 0 ? text : attachments.map((file) => file.name).join(`, `));
        }
    }

    // One message to the daemon, sent again under the same id while no answer comes back. A refusal is an answer; a
    // Stop or a closed tab ends the tries.
    private post(body: ProcedureInput<`agent.run`>, signal: AbortSignal): Promise<MessageReceipt | SandboxHttpError> {
        return postTurn(this.host, body, signal);
    }

    // The sandbox is known not to answer: nothing is asked of it that can wait, and what a person sends waits in the outbox.
    private get away(): boolean {
        return awayAt(this.host.box.value);
    }

    // A person's words on their way out. Known not to be answered, they are not tried at all: the refusal is what puts them
    // in the outbox in the press's own frame, where a try on a dead route would hold them as "sending" for its whole deadline.
    private async postWords(body: ProcedureInput<`agent.run`>, signal: AbortSignal): Promise<MessageReceipt | SandboxHttpError> {
        if (this.away) {
            throw new Error(t(`chat.turnClient.sandboxNoAnswer`));
        }
        return this.post(body, signal);
    }

    // Turned away at the door: the daemon refused the words before taking them, says why, and hands them back.
    private turnedAway(refusal: SandboxHttpError, bubble: number | undefined, sent: SentMessage, messageId: string): void {
        if (bubble !== undefined) {
            this.host.transcript.dropLocal(bubble);
        }
        this.words.giveBack(sent, messageId);
        // In the reader's language where the refusal is one this build knows (a turn already running), else as said.
        const reason = refusalWords(refusal.message);
        this.refused.value = reason;
        this.host.error.value = t(`chat.sandboxNotice.refusedBack`, { reason });
        // Once per refused turn, so a repeating door refusal is visible in analytics. `via` tells it from a refusal that
        // held the queue (ChatHeldMessages), which shares the event name.
        track(`turn_refused`, { via: `door`, status: refusal.status, agent: this.host.selection.provider.value });
    }

    // Hands an opened turn's words to the daemon and follows it to its end. `taken` hears exactly once whether the daemon
    // took the words: at its ack, or as the turn ends without one. Words it said into a turn already running, or queued
    // behind one, leave this window's bubble to the daemon's own row (steeredWords.ts), and this window follows that turn.
    private async deliverTurn(
        opened: OpenedTurn,
        text: string,
        attachments: readonly ChatAttachment[],
        settings: TurnSettings,
        editorContext: EditorContext | undefined,
        taken: (taken: boolean) => void = () => undefined,
        errand: TurnErrand | undefined = undefined,
    ): Promise<void> {
        const { bubble: userMessageId, controller, session } = opened;
        const { host } = this;
        // A fork names its origin on its first turn; consumed on the daemon's ack, so a refused send can retry cleanly.
        const forkOf = host.pendingForkOf.value;
        this.nameAfter(text, attachments);
        const sentAt = Date.now();
        // This window's own copy of the words, for a refusal to hand back. What the reader chose to start from is for words of their own,
        // so an errand this window composed leaves it for the next one.
        const way = errand === undefined ? this.words.takeWay() : undefined;
        const sent: SentMessage = { text, attachments, way };
        // Everything but the run, which the daemon only names in the ack below.
        const turn: Omit<TurnContext, "run"> = { sent, provider: settings.agent, account: settings.account, harness: settings.harness };
        const messageId = host.transcript.nameSent(userMessageId, this.words.idFor(text));
        this.message = messageId;
        this.moves.begin(settings);
        let elsewhere: MessageReceipt | undefined;
        const body = messageRequestBody(this.host, { ...sent, messageId, editorContext }, { opened: { settings, session }, forkOf, errand });
        try {
            const receipt = await this.postWords(body, controller.signal);
            if (receipt instanceof SandboxHttpError) {
                this.turnedAway(receipt, userMessageId, sent, messageId);
                host.selection.neverTaken();
                return;
            }
            // The ack means the words are the daemon's, whatever this tab does next; a fork's rows are already copied.
            host.pendingForkOf.value = undefined;
            taken(true);
            // A conversation in another box is registered by its ack, since no roster frame for that box reaches here.
            if (host.box.value !== undefined) {
                host.registered.value = true;
            }
            if (receipt.delivered !== `started` || receipt.run === undefined) {
                host.transcript.dropLocal(userMessageId);
                this.leftWith(receipt, sent, messageId);
                elsewhere = receipt;
            } else {
                this.ranOn(settings);
                await this.follow(receipt.run, turn, userMessageId, controller);
            }
        } catch (err) {
            this.turnBroke(err, userMessageId, sent, unsentOf(body, sent, sentAt));
        } finally {
            // Heard already on the ack, so this only speaks for a turn that ended without one.
            taken(accepted(this.phase.value));
            this.endTurn();
        }
        // Another turn holds the conversation: the words went into it or wait behind it, so that turn is the one to follow.
        if (elsewhere !== undefined) {
            await this.followLeft(elsewhere);
        }
    }

    // Follows the run a send started, from the ack on: every head replaces this run's rows with the daemon's, from the
    // bubble above, keeping its id.
    private async follow(run: string | undefined, turn: Omit<TurnContext, "run">, bubble: number, controller: AbortController): Promise<void> {
        if (run === undefined) {
            return;
        }
        const { host } = this;
        this.move({ kind: `accepted`, run });
        if (turn.sent !== undefined && this.message !== undefined) {
            this.inFlight.carries(this.message, { text: turn.sent.text, attachments: turn.sent.attachments.map((file) => file.path) });
        }
        if (this.stopOnAck) {
            this.stopRun({ run });
        }
        await this.followOn(run, controller, (head) => {
            host.transcript.attachRun(head, this.moves.drawn ?? bubble);
            return { ...turn, ...this.moves.served, run: head.run };
        });
    }

    // Follows a run to its end and, where a pick moved the turn before it was sent, the run it went on as: one turn here.
    private async followOn(run: string | undefined, controller: AbortController, attached: RunRenderer["attached"], after?: string): Promise<FollowEnd> {
        const { host, moves } = this;
        const renderer: RunRenderer = {
            attached: (head) => {
                const context = attached(head);
                if (context !== undefined) {
                    this.inFlight.heard(head.rows);
                    this.departed(head.unsent === true ? `waiting` : undefined);
                }
                return context;
            },
            entry: (entry, context, replay) => {
                const draw = (): void => host.transcript.push(entry, context, replay);
                if (!moves.withholds(entry, context, draw)) {
                    draw();
                }
            },
            // Drawn in a pane, it goes ahead of a run nobody is looking at where streams are rationed.
            watched: () => host.transcript.panes.value > 0,
        };
        let end = await followRun(host.conversationId, run, renderer, controller, host.box.value, after);
        for (let next = await moves.next(); next !== undefined && !controller.signal.aborted; next = await moves.next()) {
            this.move({ kind: `moved`, run: next });
            end = await followRun(host.conversationId, next, renderer, controller, host.box.value);
        }
        return end;
    }

    /** What the sandbox says of the live turn's request: on each attach, as it leaves, and as a stop calls it back (turnFacts.ts). */
    departed(unsent: `waiting` | `calledBack` | undefined): void {
        this.move({ kind: `departed`, unsent });
        if (unsent !== `calledBack`) {
            return;
        }
        this.host.selection.unsend();
        this.back.called(this.ending.value === `stop`, this.liveRun.value);
    }

    /** Moves the live turn onto what the composer holds, while nothing of it has been sent; false where no such turn is live. */
    moveTurn(): boolean {
        const phase = this.phase.value;
        if (phase.kind !== `running` || phase.unsent !== `waiting` || phase.ending !== undefined) {
            return false;
        }
        this.moves.start(phase.run);
        return true;
    }

    // Words for the turn this window follows: the daemon says them into it where it takes words, or queues them behind
    // it. No row is drawn here (one under the streaming answer would split it): the words stand at the chat's foot
    // (`inFlight`) until the daemon's own row, or the queue every window shows, has them.
    private async sayInto(
        text: string,
        attachments: readonly ChatAttachment[],
        editorContext: EditorContext | undefined,
        booking: TurnBooking | undefined = undefined,
        sending: SentWords = this.inFlight.begin(
            text,
            attachments.map((file) => file.path),
            booking,
        ),
    ): Promise<void> {
        const { host } = this;
        this.refused.value = undefined;
        const settings = host.selection.turnSettings();
        const messageId = this.words.idFor(text);
        this.inFlight.named(sending.key, messageId);
        const sent: SentMessage = { text, attachments, way: this.words.takeWay() };
        // A booked fork names its origin, copied when it runs (turn-transcript.ts, once); kept, so a send meanwhile carries it.
        const forkOf = booking === undefined ? undefined : host.pendingForkOf.value;
        const body = messageRequestBody(this.host, { ...sent, messageId, editorContext }, { booking, forkOf });
        try {
            const receipt = await this.postWords(body, new AbortController().signal);
            if (receipt instanceof SandboxHttpError) {
                this.inFlight.end(sending.key);
                this.turnedAway(receipt, undefined, sent, messageId);
                return;
            }
            this.inFlight.took(sending.key, receipt.delivered);
            if (receipt.delivered === `started`) {
                // The turn it was typed into ended meanwhile, so these words opened one of their own on the settings.
                this.ranOn(settings);
                // A scheduled send the daemon started after all (what it waited for had come): this window follows it.
                if (booking !== undefined) {
                    await this.reattach();
                }
            } else if (booking !== undefined && receipt.delivered === `queued`) {
                host.queue.hear(withBooked(host.queue.value, { id: messageId, text, attachments: sending.attachments }, booking));
            }
        } catch {
            // no answer at all is what the outbox is for: the words wait where they were sent, and go
            // again once the sandbox is back, drawn as waiting there instead.
            this.inFlight.end(sending.key);
            this.outbox.keep(unsentOf(body, sent, sending.sentAt));
        }
    }

    // Words the sandbox took into something other than a turn opened here: said into another turn, or queued behind one. They
    // stand on until that turn's rows or the queue show them, which a busy sandbox may take a while to say.
    private leftWith(receipt: MessageReceipt, { text, attachments }: SentMessage, messageId: string): void {
        this.inFlight.standOn([{ id: messageId, text, attachments: attachments.map((file) => file.path) }], receipt.delivered === `queued` ? `queued` : `taken`);
    }

    // The turn that has the conversation those words went to is the one to follow.
    private async followLeft(receipt: MessageReceipt): Promise<void> {
        await (receipt.delivered === `steered` ? followSteered(this, receipt.run) : this.reattach());
    }

    /**
     * Takes in the queue the sandbox holds now. `taken` says a turn this window does not draw yet has what left it: those
     * words stand as sending until it does, or a held message that went out by itself was gone until its turn was read.
     */
    hearQueue(queue: ConversationQueue | undefined, taken: boolean): void {
        const waited = this.waitingWords();
        this.host.queue.hear(queue);
        if (taken) {
            this.wentOut(waited);
        }
    }

    // The person's words this window draws as waiting.
    private waitingWords(): readonly QueuedMessage[] {
        return (this.shownQueue.value?.items ?? []).filter((item) => item.voice === `person` && item.continues !== true);
    }

    // Which of them a press naming these lets go: a hold is lifted by any press, so what it kept goes along.
    private releasedBy(ids: readonly string[] | undefined): readonly QueuedMessage[] {
        const going = new Set([...(ids ?? []), ...heldBy(this.shownQueue.value).map((item) => item.id)]);
        return this.waitingWords().filter((item) => going.has(item.id));
    }

    private wentOut(waited: readonly QueuedMessage[]): void {
        const still = new Set(this.waitingWords().map((item) => item.id));
        this.inFlight.standOn(waited.filter((item) => !still.has(item.id)), `taken`);
    }

    // Where a sent turn's request or stream threw. A user-initiated Stop aborts the fetch, which is expected, not an error
    // to surface, and its words go back to the composer. A send the daemon never answered waits where it was sent instead
    // (sendOutbox.ts), and goes again once the sandbox is back: nothing about it is the person's to redo.
    private turnBroke(err: unknown, bubble: number, sent: SentMessage, unsent: OutboxEntry): void {
        const stopped = err instanceof DOMException && err.name === `AbortError`;
        if (!accepted(this.phase.value)) {
            this.host.transcript.dropLocal(bubble);
            if (!stopped) {
                this.outbox.keep(unsent);
                return;
            }
            this.words.giveBack(sent, unsent.messageId);
            this.host.selection.neverTaken();
            this.host.error.value = null;
            return;
        }
        if (!stopped) {
            this.host.error.value = messageOr(err, t(`chat.turnClient.chatFailed`));
        }
    }

    // Moves the run's phase; the one write to it.
    private move(event: RunEvent): void {
        this.phase.value = advance(this.phase.value, event);
    }

    // What it means for a turn to be live in this window: opened by a send (not yet accepted: nothing is delivered until
    // the daemon says so) or attached to by reattach() (a run the daemon already took), closed by endTurn.
    private beginTurn(event: Extract<RunEvent, { kind: `open` | `attached` }>): void {
        this.move(event);
        // The card's account of this agent is now older than what this window can see for itself.
        this.host.standing.value = undefined;
        this.stopOnAck = false;
        this.back.opened(event.kind === `attached` ? event.run : undefined);
        this.moves.begin(undefined);
        this.inFlight.opened();
        this.host.error.value = null;
        this.refused.value = undefined;
        // How the last turn ended is over, whoever started this one.
        this.host.recordedEnding.value = undefined;
        this.host.failures.clear();
        this.cutShort.value = false;
        this.liveTools = new Set();
    }

    // Settle it: drain the typewriter, drop streaming affordances, and mirror the finished transcript. What waited behind
    // the turn goes out as the next one, which this window follows: a box whose roster is polled would say so late.
    private endTurn(): void {
        const { host } = this;
        const phase = this.phase.value;
        const ran = this.back.calledBack.value === undefined;
        if (phase.kind === `running`) {
            this.ended = phase.run;
        }
        host.transcript.settle();
        this.cutShort.value = ran && phase.kind === `running` && (phase.ending !== undefined || host.failures.failedTurn);
        this.move({ kind: `settled` });
        // A turn that ran to its own end, nobody stopping it and nothing failing: the funnel's last milestone.
        if (phase.kind === `running` && phase.ending === undefined && ran && host.error.value === null && !host.failures.failedTurn) {
            noteTurnCompleted(host.selection.provider.value);
        }
        const waiters = this.settleWaiters;
        this.settleWaiters = [];
        for (const settled of waiters) {
            settled();
        }
        // Only what nothing holds goes: a booked message waits for its own time, a held one for a press.
        const queue = host.queue.value;
        if (phase.kind === `running` && unbookedOf(queue).length > 0 && holdOfQueue(queue) === undefined) {
            void this.followQueued(phase.run);
        }
        this.message = undefined;
        // An in-turn retry belongs to the turn that was retrying; whatever it settled as, the wait is over.
        this.providerRetry.value = undefined;
        // An extension's status lines belong to the turn that set them, and so do the pages it was still writing.
        this.agentStatus.value = new Map();
        this.pageDrafts.value = new Map();
        this.fileDrafts.value = new Map();
        host.failures.settled();
        // A switch made while this turn ran held its divider back; the turn's over, so it goes here. No-op otherwise.
        host.selection.apply({ kind: `settled` });
        // The divider of a pick the turn went out on stands again, since it never ran on it.
        if (!ran) {
            host.selection.reassertSwitchNotice();
        }
        host.transcript.persist(false, phase.kind === `running` && phase.controller.signal.aborted ? phase.run : undefined);
        // The sandbox just answered for a whole turn: whatever waits to go out goes now. Not after a send it never answered,
        // whose words just joined the outbox and wait on its ladder.
        if (phase.kind === `running` && this.outbox.entries.value.length > 0) {
            void this.outbox.flush();
        }
        // A remote conversation has no roster watch to invalidate its cached read, so the turn ending here is the signal.
        if (host.box.value !== undefined) {
            invalidateAgentTranscript(host.conversationId, host.box.value);
        }
    }

    /**
     * Continue, one command (agent.run `continues`): the sandbox sends a turn it holds again, on the pick the composer
     * holds now, and otherwise goes on in the session with a note of its own. Neither adds a word of the person's to the
     * conversation, so nothing is drawn here and this window follows the run that starts. `from` is what the press was made
     * on: its offer goes back with it, so a press made on an older picture of the chat starts nothing. `onto` is another
     * account to go on on (continueOn).
     */
    async continueTurn(options: ContinueOptions, from: PressedOn, onto?: string): Promise<void> {
        if (this.continuing.value) {
            return;
        }
        this.continuing.value = true;
        try {
            if (this.unwinding) {
                await this.afterEnding();
            }
            // compat(daemon<1.471.0): a sandbox that names no offer takes the held turn's routing at a door of its own
            if (!this.streaming.value && !(from.offer === undefined && (await this.resumeHeldTurn(options, from)))) {
                await this.carryOn(options, from, onto);
            }
        } catch (error) {
            this.host.error.value = messageOr(error, t(`chat.turnClient.sandboxNoAnswer`));
        } finally {
            this.continuing.value = false;
        }
    }

    // Which way a held turn goes on: the pick still on its way to the sandbox, else the press's own, else the card's.
    private handoffFor(options: ContinueOptions, from: PressedOn): HandoffMode | undefined {
        return this.handoffAsked ?? options.handoff ?? from.pickUp?.held?.handoff?.chosen;
    }

    private async carryOn(options: ContinueOptions, from: PressedOn, onto?: string): Promise<void> {
        const { host } = this;
        host.error.value = null;
        host.peek.value = false;
        const picked = host.selection.turnSettings({ insist: options.retest !== true });
        const settings: TurnSettings = onto === undefined ? picked : { ...picked, account: onto, accountPicked: true };
        const handoff = this.handoffFor(options, from);
        const went = from.pickUp?.held === undefined ? `sent` : `rerun`;
        const take =
            onto === undefined
                ? undefined
                : takenAsItOpens(host, { account: onto, carry: options.carry !== false, handoff }, went, () => this.cutSegment());
        if (take === undefined) {
            host.selection.apply({ kind: went });
        }
        const body = turnRequestBody({
            messageId: uuid(),
            // Never read beside `continues`; a turn has to carry some words to be taken at all.
            text: continuationFor(host.transcript.messages.value),
            conversationId: host.conversationId,
            title: host.title.value,
            isolated: host.isolated.value,
            runner: host.runner.value,
            box: host.box.value,
            mode: host.selection.mode.value,
            settings,
            // An offer is on the sandbox's own card for the conversation, whether or not a roster frame has said so here yet.
            registered: from.offer !== undefined || host.registered.value,
            session: host.session.value,
            forkOf: undefined,
            attachmentPaths: [],
            mentionedPaths: [],
            editorContext: undefined,
            continues: true,
        });
        if (from.offer !== undefined) {
            body.offer = from.offer;
        }
        const carry = carryOf(options, settings, host.session.value, from.pickUp?.held);
        if (carry !== undefined) {
            body.carry = carry;
        }
        if (handoff !== undefined) {
            body.handoff = handoff;
        }
        const receipt = await this.post(body, new AbortController().signal);
        if (!(receipt instanceof SandboxHttpError)) {
            if (receipt.delivered === `started` && take === undefined) {
                this.ranOn(settings);
            }
            await this.reattach(undefined, take);
            take?.();
            return;
        }
        // A 409 is a turn already running, or a chat gone on since the press was offered: the run that has it is followed,
        // and with none to follow the refusal is said, beside the press the card offers now.
        if (receipt.status !== 409 || (await this.reattach()) === false) {
            host.error.value = refusalWords(receipt.message);
        }
    }

    // Lets the conversation's held queue go, on the pick the composer holds now: what a fixed failure, a reconnected
    // account or a press on the held queue means. A turn it starts is followed here. Named messages (a booked one's Send
    // now) go, and from a sandbox that books each message, a press naming none lets go only what the hold kept: every
    // booking stays on its time. An older sandbox is sent no ids, and lets its whole queue go, as it always did. Named
    // messages go on the account shown even past a spent reading of it (`insist`), as their Send now says.
    async resume(ids?: readonly string[]): Promise<void> {
        const { host } = this;
        host.error.value = null;
        const returned = this.inFlight.returned();
        if (returned !== undefined) {
            await returned;
        }
        const settings = host.selection.turnSettings({ insist: ids !== undefined });
        const queue = host.queue.value;
        const named = perMessage(queue) ? { ids: [...(ids ?? unbookedOf(queue).map((item) => item.id))] } : {};
        const press = this.inFlight.letGo(this.releasedBy(ids));
        const waited = this.waitingWords();
        let released: Awaited<ReturnType<typeof sandboxRpc.agent.queueResume>> | SandboxHttpError;
        try {
            released = await orRefusal(
                sandboxRpc.agent.queueResume(
                    { conversationId: host.conversationId, routing: heldRouting(settings, host.session.value, {}), ...named },
                    { context: { at: host.box.value } },
                ),
            );
            // The queue the press left, ahead of a roster frame a busy sandbox may deliver long after the turn it started.
            if (!(released instanceof SandboxHttpError)) {
                host.queue.hear(released.queue);
            }
        } finally {
            this.inFlight.letWent(press);
        }
        if (released instanceof SandboxHttpError) {
            host.error.value = released.message;
            return;
        }
        if (released.run !== undefined) {
            this.wentOut(waited);
        }
        // A press the sandbox held (a spent allowance, a paused queue) otherwise changes nothing on screen and reads as
        // broken: its reason goes on the error line, which the next press clears.
        if (released.reason !== undefined) {
            host.error.value = released.reason;
        }
        if (released.run !== undefined) {
            this.ranOn(settings);
            await this.reattach();
        }
    }

    // Drop the session ref and terminal/browser handles when the next turn opens a fresh session, a new tmux session:
    // moveHeldTurn's, whose command retires the session by itself. Every other cut is the daemon's word, a session frame
    // naming a new session (turnFacts.ts).
    private cutSegment(): void {
        this.host.session.value = undefined;
        this.host.agentTerminal.value = undefined;
        this.host.agentBrowser.value = undefined;
    }

    // compat(daemon<1.471.0): the held turn sent again at a door of its own, which takes the routing whole; false leaves it
    // to carryOn. No message is appended: a press is the same request again, so the daemon resumes with a note.
    private async resumeHeldTurn(options: ContinueOptions, from: PressedOn): Promise<boolean> {
        if (from.pickUp?.held === undefined) {
            return false;
        }
        const handoff = this.handoffFor(options, from);
        // Where it re-runs, and in which session, is the daemon's to say; a new session it names cuts the segment then.
        const session = this.host.session.value;
        const settings = this.host.selection.turnSettings({ insist: options.retest !== true });
        const carry = carryOf(options, settings, session, from.pickUp.held);
        const routing = heldRouting(settings, session, { ...(carry === undefined ? {} : { carry }), ...(handoff === undefined ? {} : { handoff }) });
        this.host.selection.apply({ kind: `rerun` });
        const resumed = await this.askResume(routing);
        if (resumed === undefined) {
            return false;
        }
        if (resumed === `refused`) {
            return true;
        }
        // A 409 is a re-run somebody else's press already started, on its own routing, not on this one's.
        if (resumed === `ran`) {
            this.ranOn(settings);
        }
        await this.reattach();
        return true;
    }

    // Records how a spent allowance's held turn continues once sent again: carry the session, trim it, or summarise it.
    // Starts nothing; the card, which every window reads, then says the pick.
    async chooseHandoff(handoff: HandoffMode): Promise<boolean> {
        const { host } = this;
        this.handoffAsked = handoff;
        try {
            await sandboxRpc.agent.chooseHandoff({ conversationId: host.conversationId, handoff }, { context: { at: host.box.value } });
            return true;
        } catch (error) {
            host.error.value = messageOr(error, t(`chat.handoffChoice.notSaved`));
            return false;
        } finally {
            if (this.handoffAsked === handoff) {
                this.handoffAsked = undefined;
            }
        }
    }

    /**
     * Continue, on another account: the move and the press in one, so nothing can run on the old account between them.
     * `carry` keeps the session across the move and false opens a fresh one from the record; `handoff`, where the held turn
     * offers a choice, says which of the three ways it goes on and wins over `carry`. True, doing nothing, while a press is
     * under way, so no second one moves it again. False, doing nothing, where the caller has to pick and press by itself: a
     * turn already runs here, or the chat is another box's, whose accounts are not ours.
     */
    async continueOn(from: PressedOn, account: string, carry: boolean, handoff?: HandoffMode): Promise<boolean> {
        if (this.continuing.value) {
            return true;
        }
        const { host } = this;
        if (this.streaming.value || host.box.value !== undefined) {
            return false;
        }
        if (from.offer !== undefined) {
            await this.continueTurn({ carry, ...(handoff === undefined ? {} : { handoff }) }, from, account);
            return true;
        }
        // compat(daemon<1.471.0): a sandbox that names no offer moves a held turn and re-runs it by `switchAccount`, within
        // the provider the turn is held on (2026-12-17); with nothing held it is a pick and a press.
        const provider = host.selection.provider.value;
        if (!host.registered.value || from.pickUp?.held === undefined || (host.session.value?.provider ?? provider) !== provider) {
            return false;
        }
        this.continuing.value = true;
        try {
            if (this.stopping !== undefined) {
                await this.stopping;
            }
            await moveHeldTurn(this, host, { account, carry, handoff }, () => this.cutSegment());
        } catch (error) {
            // Unreachable, not refused: said on the error line, and the held turn stays for the next press.
            host.error.value = messageOr(error, t(`chat.turnClient.sandboxNoAnswer`));
        } finally {
            this.continuing.value = false;
        }
        return true;
    }

    // Whether the daemon now runs the held turn: re-run by this press (`ran`), or already running (`running`, a 409, which
    // following answers); undefined when it holds nothing or is unreachable, so the caller continues instead and an
    // offline press still works. Other refusals keep their own reason: they do not mean the held turn is gone.
    private async askResume(routing: ResumeRouting | undefined): Promise<`ran` | `running` | `refused` | undefined> {
        try {
            await sandboxRpc.agent.resume(
                { conversationId: this.host.conversationId, ...(routing === undefined ? {} : { routing }) },
                { context: { at: this.host.box.value } },
            );
            return `ran`;
        } catch (error) {
            if (error instanceof SandboxHttpError) {
                if (error.status === 409) {
                    return `running`;
                }
                if (error.status !== 404) {
                    this.host.error.value = error.message;
                    return `refused`;
                }
            }
            return undefined;
        }
    }

    // Send a turn the sandbox kept after the door turned it away (a fix press, a peer's message): the press runs it as
    // it was started, routing and all, unless the composer holds an account the daemon has not taken (a pick made since,
    // or one it refused to move to), or the person picked another runtime or model: the press names the pick, as Continue
    // does for a held turn. A sandbox that no longer keeps it (a restart since) gets its words
    // as a send.
    async resendKept(kept: { readonly text: string; readonly attachments: readonly ChatAttachment[] }): Promise<void> {
        if (this.streaming.value) {
            return;
        }
        const { host } = this;
        host.error.value = null;
        const settings = host.selection.turnSettings();
        const named = host.selection.routingPicked.value || accountIntent(settings, { registered: true, session: host.session.value }) !== undefined;
        const resumed = await this.askResume(named ? heldRouting(settings, host.session.value, {}) : undefined);
        if (resumed === undefined) {
            await this.say(kept.text, kept.attachments);
            return;
        }
        if (resumed === `refused`) {
            return;
        }
        if (resumed === `ran`) {
            this.ranOn(settings);
        }
        await this.reattach();
    }

    // A turn or press on these settings started at the daemon: a hand-picked account it went out on is honoured, so the
    // next turn follows the daemon's record again (the selection spends only the pick these settings carried). One that
    // only queued, or went into the live turn, carried it nowhere yet.
    private ranOn(settings: TurnSettings): void {
        this.host.selection.apply({ kind: `accountTaken`, account: settings.account });
    }

    // What the sandbox said to words that waited (turnOutbox.ts): a refusal hands them back as one at the door does, a turn
    // of their own is followed here from a bubble of its own, and words said into a live turn or queued behind it are that
    // turn's to draw, as are words whose first try had arrived after all.
    private answered(entry: OutboxEntry, receipt: MessageReceipt | SandboxHttpError): void {
        const sent: SentMessage = { text: entry.text, attachments: entry.attachments };
        if (receipt instanceof SandboxHttpError) {
            this.turnedAway(receipt, undefined, sent, entry.messageId);
            if (!this.host.registered.value) {
                this.host.selection.unplace();
            }
            return;
        }
        if (entry.body.forkOf !== undefined) {
            this.host.pendingForkOf.value = undefined;
        }
        if (this.host.box.value !== undefined) {
            this.host.registered.value = true;
        }
        const { transcript } = this.host;
        if (receipt.delivered === `started` && receipt.run !== undefined && !this.streaming.value && !transcript.prompts.value.includes(entry.messageId)) {
            void this.followTaken(receipt.run, entry, sent);
            return;
        }
        this.leftWith(receipt, sent, entry.messageId);
        void this.followLeft(receipt);
    }

    // A waiting message the sandbox took as a turn of its own: drawn as sent and followed from its ack, the run's head
    // drawn over its bubble.
    private async followTaken(run: string, entry: OutboxEntry, sent: SentMessage): Promise<void> {
        const row = sentBubble(sent.text, sent.attachments, entry.body.editorContext);
        const bubble = this.host.transcript.append({ ...row, messageId: entry.messageId, sentAt: entry.sentAt });
        const controller = new AbortController();
        this.beginTurn({ kind: `open`, composing: false, controller, startedAt: Date.now() });
        this.message = entry.messageId;
        // Whose rows these are, as the request named them; what it left to the sandbox's defaults, as this chat stands.
        const { selection } = this.host;
        const turn: Omit<TurnContext, "run"> = {
            sent,
            provider: entry.body.agent ?? selection.provider.value,
            account: entry.body.account,
            harness: entry.body.harness ?? selection.harness.value,
        };
        try {
            await this.follow(run, turn, bubble, controller);
        } catch (err) {
            this.turnBroke(err, bubble, sent, entry);
        } finally {
            this.endTurn();
        }
    }

    // User-initiated Stop: hard-cancel the turn daemon-side and let its stream draw the rest, the same way everywhere. The
    // turn reads as ended from this frame (`ending`); a second press on a turn already ending asks nothing more.
    stop(): void {
        if (!this.streaming.value || this.ending.value !== undefined) {
            return;
        }
        this.host.peek.value = false;
        this.back.pressed(this.liveRun.value, this.message);
        this.endedByReader(`stop`);
        // A card the turn was parked on goes with it, as the daemon will record it: frozen at the press, so nothing still
        // offers an answer to a turn that is over.
        this.host.transcript.cancelPendingCards();
        // Nothing has left for the daemon to cancel: aborting the composing read ends the turn (startErrand).
        if (this.phase.value.kind === `composing`) {
            this.abort();
            return;
        }
        // A Stop names its turn, so one landing after that turn ended cannot cancel whatever the conversation started
        // next: by its run once the daemon named it, by the message it carries while the send is unanswered.
        const phase = this.phase.value;
        if (phase.kind === `running`) {
            this.stopRun({ run: phase.run });
            return;
        }
        if (this.message === undefined) {
            this.stopLocally();
            return;
        }
        this.stopRun({ messageId: this.message });
    }

    // A Stop is still unwinding: its answer outstanding, or the turn it ended still streaming. Asked before waiting, so a
    // press with nothing to wait for opens its turn in its own frame, as it always did.
    private get unwinding(): boolean {
        return this.stopping !== undefined || this.ending.value !== undefined;
    }

    // What anything opened after a Stop waits for: the daemon letting the conversation go (the Stop's own answer), then
    // this window's stream of the ended turn closing, bounded so a stream that never closes cannot hold the words.
    private async afterEnding(): Promise<void> {
        if (this.stopping !== undefined) {
            await this.stopping;
        }
        if (this.ending.value === undefined) {
            return;
        }
        await within(new Promise<void>((settled) => this.settleWaiters.push(settled)), ENDING_CLOSE_MS, undefined);
    }

    // Asks the daemon to cancel this turn. The request is retained as a barrier: its response means the run has released
    // the conversation lock. A run already over needs nothing here, its stream ends on its own; a message the daemon
    // has not made a turn of yet is stopped once its ack names the run. A named run waits for a sandbox that is away: the
    // turn may well be running there, so failing at once would draw it stopped while it went on.
    private stopRun(target: { readonly run: string } | { readonly messageId: string }): void {
        this.stopOnAck = false;
        const tell = (named: typeof target) =>
            sandboxRpc.agent.stop({ conversationId: this.host.conversationId, ...named }, { context: { at: this.host.box.value } });
        const ask = (named: typeof target) => (`run` in named && this.away ? whenAnswering(() => this.host.box.value).then(() => tell(named)) : tell(named));
        const stopping = (`run` in target ? this.moves.standing(target.run, (run) => ask({ run })) : ask(target)).then(
            async (answer) => {
                if (answer.unsent !== undefined) {
                    this.departed(`calledBack`);
                    await this.back.returned(answer.unsent);
                } else if (!answer.stopped && `messageId` in target) {
                    this.stopWhenTaken();
                }
            },
            () => this.stopLocally(),
        );
        this.stopping = stopping;
        void stopping.finally(() => {
            if (this.stopping === stopping) {
                this.stopping = undefined;
            }
        });
    }

    // The Stop for a send the daemon had not made a turn of when it was asked: its run is stopped as soon as it has one.
    private stopWhenTaken(): void {
        const phase = this.phase.value;
        if (phase.kind === `running`) {
            this.stopRun({ run: phase.run });
            return;
        }
        this.stopOnAck = phase.kind === `sending`;
    }

    // This side of a turn ending on the reader's say-so: mark it ended. Shared by Stop and by a dismissed question, which
    // ends the turn daemon-side with no request of its own here; the daemon holds its queue for both, and offers the way
    // back on the card once it has let go.
    endedByReader(by: TurnEnding): void {
        this.move({ kind: `ended`, by });
        this.host.transcript.persist();
    }

    // The stop the daemon never heard: this window draws the ending itself, freezes the cards, and drops the stream it
    // can no longer trust.
    private stopLocally(): void {
        this.host.transcript.cancelPendingCards();
        this.host.transcript.notice(t(`chat.sandboxNotice.stopped`), `happened`);
        this.abort();
        this.host.transcript.persist();
    }

    // Aborts this tab's attach stream; whatever streamed stays in the transcript, the run keeps running detached.
    // Called bare when the tab closes: the turn lands its work, and reopening reattaches to it.
    abort(): void {
        this.host.transcript.settle();
        this.abortProbes();
        this.queuedFollow.abort();
        const phase = this.phase.value;
        if (phase.kind !== `idle`) {
            phase.controller.abort();
        }
    }

    private abortProbes(): void {
        for (const probe of this.probes) {
            probe.abort();
        }
        this.probes.clear();
    }

    // Follows the turn the queue starts behind one that just ended. One ask: the sandbox waits for that run to start and
    // opens on it (attach `after`), since it, not this window, hears the start. A sandbox from before that answers at
    // once with the run that just ended; that one is looked for again a few times, until found or a turn is live.
    private async followQueued(ended: string): Promise<void> {
        const signal = this.queuedFollow.next();
        try {
            const first = await this.follows(ended, ended);
            if (!first.older || signal.aborted || this.streaming.value) {
                return;
            }
            // allow(product-polling): the answer named the run that just ended, not the queued one, so it is asked a few more times on a backoff
            for (let attempt = 1; attempt <= FOLLOW_ATTEMPTS; attempt += 1) {
                await sleep(FOLLOW_MS * attempt, { signal });
                if (signal.aborted || this.streaming.value || (await this.reattach(ended))) {
                    return;
                }
            }
        } finally {
            this.queuedFollow.done(signal);
        }
    }

    // Attach to a turn already running daemon-side (before a reload, from another window or device, or one the queue
    // started). False when nothing is live, so the caller falls back to hydration; undefined when the daemon could not be
    // asked (FollowEnd), which is no answer at all. `passed` is a run this window has already seen to its end, which a
    // head naming it stands down for; `heard` sees each head this window takes, before the turn opens on it and it is drawn.
    async reattach(passed?: string, heard?: Heard): Promise<FollowEnd> {
        return (await this.follows(passed, undefined, heard)).end;
    }

    /**
     * Follows the run a read of the record named live (`live`), unless this window already saw that run end: false, as
     * for nothing running, without asking. Otherwise what reattach answers.
     */
    async attachLive(live: string): Promise<FollowEnd> {
        return live === this.ended ? false : this.reattach(this.ended);
    }

    // An attach as reattach makes it, saying too whether the daemon opened on `passed` itself (`older`): asked to follow
    // on `after` it, only a sandbox too old to wait for the next run does.
    private async follows(passed?: string, after?: string, heard?: Heard): Promise<{ readonly end: FollowEnd; readonly older: boolean }> {
        if (this.streaming.value) {
            return { end: true, older: false };
        }
        const { host } = this;
        const controller = new AbortController();
        this.probes.add(controller);
        let engaged = false;
        let older = false;
        const attached = (head: AttachHead): TurnContext | undefined => {
            older ||= after !== undefined && head.run === after;
            // A send that started between this probe's entry check and the daemon's reply owns the stream.
            if (!engaged && (this.streaming.value || head.run === passed)) {
                return undefined;
            }
            heard?.(head);
            if (!engaged) {
                engaged = true;
                // The daemon is streaming this run at us, so it's already its own record; nothing here is undelivered.
                this.beginTurn({ kind: `attached`, controller, startedAt: head.startedAt, run: head.run });
            }
            // This window may have drawn this run already; the head's rows replace what it holds, nothing draws twice.
            host.transcript.attachRun(head, this.moves.drawn);
            // No `sent`: this window did not type these words, so a refusal has nothing of its own to hand back and
            // must not lift another composer's message into this one.
            return {
                run: head.run,
                provider: host.selection.provider.value,
                account: host.selection.account.value,
                harness: host.selection.harness.value,
            };
        };
        try {
            const end = await this.followOn(undefined, controller, attached, after);
            return { end, older };
        } finally {
            this.probes.delete(controller);
            if (engaged) {
                this.endTurn();
            }
        }
    }
}
