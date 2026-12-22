import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import type { AutoApproveMark } from "@intentic/sandbox-contract/schemas/auto-approve";
import type { AgentHarness, AgentProvider, EditorContext, PermissionMode, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { computed, type ComputedRef, inject, type InjectionKey, shallowRef, watch, type WritableComputedRef } from "vue";
import { type AgentStanding, turnInFlight, unregistered } from "../../agent-status/agentStatus-standing";
import { localFace } from "../../../app/environments/local";
import { reloadOnHotUpdate } from "../../../app/hotReload";
import { Conversation } from "../session/conversation";
import { seedFork } from "../session/forkSeed";
import type { PendingAttachment } from "../../../features/chat/drafts/useChatAttachments";
import { providerCommands } from "../../providers/providerCatalog";
import { computerMode, markOf } from "../computer/computerPosture";
import { turnDefaults, type TurnPick } from "../run/turnDefaults";
import { type ContinueOptions, type PickUp, pickUpOfPress, withCardBooking } from "../endings/pickUp";
import { wayOutOf } from "../endings/wayOut";
import type { ForkLink } from "../run/turnRequest";
import { reopensAtOf } from "@intentic/sandbox-contract/models/plan-pools";
import { providerReadyOn } from "../../providers/access";
import { type ChatAttachment, type ChatMessage, continuationFor, newestPermission } from "../transcript/transcript";
import { newestOf } from "../transcript/transcriptScan";
import { endingOfTab } from "../tabs/tabFacts";
import { conversations, focusComposer, setConversations } from "../tabs/useChat-tabs";
import { loadProviderModels } from "../accounts/useChat-catalog";
import { accountsOf } from "../accounts/useChat-accounts";
import { track } from "../../../app/analytics";
import { waitKindOf } from "./pendingAsks";
import { bookedGroups, holdOfQueue, unbookedOf, withoutMessage } from "../drafts/bookings";
import type { TurnBooking } from "../drafts/sendLater";
import { type PromptAuthor, severalPeopleIn } from "../transcript/promptAuthor";
import { useAuth } from "../../../client/auth/useAuth";

// The board's card for a conversation (useAgents.agentById), handed to a view by its pane so the facade stays clear of
// the fleet store; a view handed none reads only what its own window saw. The run it names and when it last moved are
// what tell a card that has not yet caught up with a run this window followed to its end (liveView).
type PaneCard = AgentStanding & {
    // Whether everything it asks is allowed without asking (modeOf).
    readonly autoApprove?: AutoApproveMark;
    readonly run?: string | undefined;
    readonly updatedAt?: number | undefined;
    // How many turns in a row ended on the same failure before the model answered (AgentSummary.failureRepeats).
    readonly failureRepeats?: number | undefined;
};
type CardOf = (conversationId: string) => PaneCard | undefined;

// How the pane stops a turn its card says runs while this window follows no stream of it: the board's own Stop
// (agentActions.stopAgent), naming the run the card shows, handed in for the same reason as the card.
type StopCard = (conversation: Conversation) => Promise<void>;

// How the pane puts a conversation's auto-approve mark on or takes it off (the board menu's own press), handed in likewise.
type MarkCard = (conversationId: string, on: boolean) => void;

// The run this window last stopped following, and what the card said of it at that moment.
interface LetGo {
    readonly chat: string;
    readonly run: string;
    readonly updatedAt: number | undefined;
}

// The pick-up strip's state, and the press it offers. Undefined while this window streams, since a pick-up outlives its
// failure until the next turn actually starts; the state arms the strip immediately after a send, before that turn begins.
// The card is the word on it once it says (AgentSummary.press, the daemon's one reading) and no turn of its is in flight:
// nothing to press, or the ending to carry on from (pickUpOfPress). A card without it (a sandbox older than it, a draft's)
// or one whose turn is under way leaves this window's own reading, its spent allowance's reset and booking read off the
// card once it is about this ending (withCardBooking), as before. The press goes on the pick-up shown: a reloaded window
// that never saw the frame re-runs the turn the daemon holds, rather than carrying the session on beside it. Read off the
// card as the roster has it, never the one liveView leaves out while it repeats the run this window let go of: a card
// that settled before the stream closed stays that run at that instant while the sandbox re-times, moves or fires the
// hold, and the strip then kept the frame's reset while the board said the new one. A card still saying that run is in
// flight is caught up with by the same in-flight test.
const pickUpView = (conversation: ComputedRef<Conversation>, card: ComputedRef<PaneCard | undefined>, elsewhere: ComputedRef<boolean>) => {
    const pickUp = computed((): PickUp | undefined => {
        const chat = conversation.value;
        const standing = card.value;
        // A turn runs, here or where the card names one running (another window, a wake, the sandbox's own re-run once it
        // started): nothing stopped short while it does, and an ending this window still held stood a Continue beside the
        // Stop. Not over a resume, whose strip says how the turn ended and what is bringing it back; nor over a card naming
        // no run (an older sandbox), which cannot be told from one still repeating the run this window just saw end.
        // allow(compat-untagged): today's daemon too names no run on a running card with no live run (agents-registry.ts).
        if (chat.turn.streaming.value || elsewhere.value) {
            return undefined;
        }
        const inFlight = standing !== undefined && turnInFlight(standing) && standing.status !== `landing`;
        return standing?.press === undefined || inFlight
            ? withCardBooking(chat.pickUp.value, standing)
            : pickUpOfPress(standing.press, chat.pickUp.value, standing);
    });
    return {
        pickUp,
        // The press itself: continuing re-runs a held turn or has the daemon carry the session on, a choice that reads state
        // (`TurnClient.continueTurn`) no view should ask about directly. Neither sends a message, so neither counts as one.
        continueTurn: (options?: ContinueOptions): Promise<void> => conversation.value.turn.continueTurn(options, { pickUp: pickUp.value }),
        // How a spent allowance's held turn continues once sent again: the card's hand-off pick (handoffChoice.ts), on the
        // held turn the strip shows, as the press is, so a window whose own reading is not that turn still sends it.
        chooseHandoff: (handoff: HandoffMode): Promise<boolean> => conversation.value.turn.chooseHandoff(handoff, { pickUp: pickUp.value }),
    };
};

// A turn live in this chat as the board's card says it, whoever started it (another window or device, a wake, a child's
// report, a booked send, the resume pass): `turnInFlight`, the reading the board and the pane's attach go by. The window's
// own stream says so only once it is attached, and in the gap the composer read idle over a running turn (2026-10-28,
// snug-condor-4nbi: the card said running, the user's bubble went 83 ms after the press, and the words were sent twice).
// A card still naming the run this window just followed to its end is not that: the roster settles a moment after the
// stream closes, so until it says anything newer (`updatedAt`) the card is left out, and the chat reads what its own
// window saw, as it did before. A run that went on after its stream was lost moves the card, and counts again.
const liveView = (conversation: ComputedRef<Conversation>, cardOf: CardOf | undefined, stopCard: StopCard | undefined) => {
    const card = computed(() => cardOf?.(conversation.value.conversationId));
    const letGo = shallowRef<LetGo | undefined>();
    if (cardOf !== undefined) {
        // Sync, so no frame reads the card between the stream closing and the mark being made.
        watch(
            () => [conversation.value.conversationId, conversation.value.turn.liveRun.value] as const,
            ([chat, run], [before, followed]) => {
                if (run === undefined && followed !== undefined && chat === before) {
                    letGo.value = { chat, run: followed, updatedAt: card.value?.updatedAt };
                }
            },
            { flush: `sync` },
        );
    }
    // The card, unless it only repeats what it said of the run this window let go of.
    const shown = computed(() => {
        const standing = card.value;
        const gone = letGo.value;
        const behind =
            standing !== undefined &&
            gone !== undefined &&
            gone.chat === conversation.value.conversationId &&
            standing.run === gone.run &&
            standing.updatedAt === gone.updatedAt;
        return behind ? undefined : standing;
    });
    // Not a land: `landing` is the card's land lease, never a turn, so words sent then start one of their own and there is no
    // turn for a Stop to end. A resume is one (the daemon carrying the chat on by itself), whose words wait behind it.
    const cardLive = computed(() => shown.value !== undefined && turnInFlight(shown.value) && shown.value.status !== `landing`);
    // What a Stop can end: a turn this window follows, or one the card says runs. Not a resume, which runs nothing until
    // its re-run starts (conversation-status.ts): a Stop there found no run (turn-doors.ts stopTurn answers `stopped:
    // false`), the card flashed "stopping" and went back to resuming, and the board refuses it ("picking back up",
    // laneDrop.ts). Its way off is the strip's answer to how it ended.
    const turnStoppable = computed(() => conversation.value.turn.streaming.value || (cardLive.value && shown.value?.status !== `resuming`));
    return {
        ...pickUpView(
            conversation,
            card,
            computed(() => turnStoppable.value && shown.value?.run !== undefined),
        ),
        // A person ended the live turn and it is only unwinding (`stopping`, `dismissing`), read off the same card the
        // board draws (endingOfTab), so the live line, the Stop button and the composer change in the press's own frame and
        // say what the board says, wherever the press was made. Undefined outside a live turn and for one nobody ended.
        ending: computed(() => endingOfTab(conversation.value, shown.value)),
        cardLive,
        // A turn is live here: this window follows its stream, or the card says one runs. What the composer's Stop, its
        // Escape and its reading of a press (steer, queue) go by; `streaming` stays this window's own stream.
        turnLive: computed(() => conversation.value.turn.streaming.value || cardLive.value),
        // Whether that live turn has a run a Stop ends: what the composer's Stop button, its Escape and their hints go by.
        turnStoppable,
        // Stop, for whichever turn is live: one this window follows by its own path (TurnClient.stop), as it always was;
        // one only the card says runs by the board's, which names the run the card shows, so a press that lands after that
        // turn ended cannot cancel the next.
        stop: (): void => {
            const chat = conversation.value;
            if (chat.turn.streaming.value || !turnStoppable.value || stopCard === undefined) {
                chat.turn.stop();
                return;
            }
            // allow(silent-catch): the press is a claim on the card, which goes back to running when the stop is refused;
            // the card saying so again is the report, as on the board.
            void stopCard(chat).catch(() => undefined);
        },
    };
};

// How the last turn failed, as the board's card says: what a held queue was refused for once the refusal's own row is
// gone, since a turn that ran nothing is never recorded and stays attachable for only a minute. Undefined for a view
// handed no card, and for a turn nothing failed. And the ways out of one that comes back the same however often it is
// sent (wayOut.ts), which every press after it reads, so none of them lights a retry the card has stopped offering.
const failureView = (conversation: ComputedRef<Conversation>, cardOf: CardOf | undefined) => ({
    lastFailure: computed(() => {
        const card = cardOf?.(conversation.value.conversationId);
        return card?.failureCode === undefined ? undefined : { code: card.failureCode, text: card.failure };
    }),
    wayOut: computed(() => wayOutOf(cardOf?.(conversation.value.conversationId) ?? {})),
});

// What the board's card says this chat waits on a person for (a question, a plan, a permission), known before this
// window has drawn the card: what keeps the composer and the pinned bar from reading idle over an agent waiting on you.
// And what it says carries the chat on with nobody pressing (`next`), the one reading the board's lane and corner take.
const waitingView = (conversation: ComputedRef<Conversation>, cardOf: CardOf | undefined) => {
    const card = computed(() => cardOf?.(conversation.value.conversationId));
    const waitsOn = computed(() => (card.value === undefined ? undefined : waitKindOf(card.value)));
    return { waitsOn, waitingOnYou: computed(() => waitsOn.value !== undefined), next: computed(() => card.value?.next) };
};

// What waits in the conversation's queue for its next turn, the same in every window, less a message this window is
// taking back (its words are already in the composer), and why it is held if it is. `queued` is all of it; `waiting` what no booking holds back, which `queuePaused` holds (a Stop, a refusal; `scheduled`
// only from a sandbox that books the whole queue); `bookedGroups` the messages booked for later, each group on its own
// time (bookings.ts).
const shownQueue = (conversation: Conversation) => withoutMessage(conversation.queue.value, conversation.turn.takingBack.value);
const queueReadings = (conversation: ComputedRef<Conversation>) => ({
    queued: computed<readonly QueuedMessage[]>(() => shownQueue(conversation.value)?.items ?? []),
    waiting: computed(() => unbookedOf(shownQueue(conversation.value))),
    queuePaused: computed(() => holdOfQueue(shownQueue(conversation.value))),
    bookedGroups: computed(() => bookedGroups(shownQueue(conversation.value))),
    // Words this window sent that neither the transcript nor the queue shows yet (sendingWords.ts).
    sending: computed(() => conversation.value.turn.sending.shown.value),
});

// Reads the running turn's own posture when one is live (a pick can't override an agent already in plan mode); a pick
// replaces it once made. In a sandbox it is not persisted to defaults: mode belongs to the conversation, not the next one.
// With an agent on this computer itself, whether it asks is the conversation's own mark (computerPosture.ts), which a pick
// moves at once, a running turn's included, and which the next new chat starts on.
const modeOf = (conversation: ComputedRef<Conversation>, cardOf: CardOf | undefined, markCard: MarkCard | undefined): WritableComputedRef<PermissionMode> => {
    // A chat not sent yet has a card drawn from its composer alone, which carries no mark: nothing is on record.
    const card = computed(() => {
        const drawn = cardOf?.(conversation.value.conversationId);
        return drawn === undefined || unregistered(drawn.status) ? undefined : drawn;
    });
    return computed<PermissionMode>({
        get: () => {
            const { turn, selection } = conversation.value;
            return localFace() === undefined
                ? (turn.liveMode.value ?? selection.mode.value)
                : computerMode({ live: turn.liveMode.value, streaming: turn.streaming.value, picked: selection.mode.value, card: card.value });
        },
        set: (value) => {
            const { turn, selection, conversationId } = conversation.value;
            selection.apply({ kind: `set`, picks: { modePick: value } });
            turn.liveMode.value = undefined;
            if (localFace() === undefined || value === `plan`) {
                return;
            }
            turnDefaults.computerMode.value = value === `bypassPermissions` ? value : `default`;
            const mark = markOf(value, card.value);
            if (mark !== undefined) {
                markCard?.(conversationId, mark);
            }
        },
    });
};

// The signed-in person, as a prompt names its author (promptAuthor.ts); undefined with nobody signed in.
const { user } = useAuth();
const selfAuthor = computed<PromptAuthor | undefined>(() => {
    if (user.value === null) {
        return undefined;
    }
    const { email, name } = user.value;
    return name ? { email, name } : { email };
});

// The signed-in person, and whether more than one person has typed here: each prompt then wears its author's face.
// One scan per pane, a boolean, so a streamed frame that adds no prompt wakes no bubble.
const authorsView = (conversation: ComputedRef<Conversation>) => ({
    self: selfAuthor,
    severalPeople: computed(() => severalPeopleIn(conversation.value.transcript.messages.value, selfAuthor.value)),
});

// One conversation, as a panel binds it: the facade every chat surface renders through. Built per pane rather than over
// `active`, since the floating window shows several conversations at once.
export const conversationView = (conversation: ComputedRef<Conversation>, cardOf?: CardOf, stopCard?: StopCard, markCard?: MarkCard) => ({
    conversation,
    messages: computed(() => conversation.value.transcript.messages.value),
    ...authorsView(conversation),
    streaming: computed(() => conversation.value.turn.streaming.value),
    ...liveView(conversation, cardOf, stopCard),
    // This chat's slash commands: its own turns' list if any, else the provider's last known list.
    availableCommands: computed<readonly AgentCommand[]>(() => {
        const own = conversation.value.availableCommands.value;
        return own.length > 0 ? own : (providerCommands.value[conversation.value.selection.provider.value] ?? []);
    }),
    awaitingDecision: computed(() => conversation.value.transcript.awaitingDecision.value),
    pendingPlanMessage: computed(() => conversation.value.transcript.pendingPlanMessage.value),
    pendingAskMessage: computed(() => conversation.value.transcript.pendingAskMessage.value),
    // Asked on every frame of a streamed turn, so through a reader of only the rows changed since it last read
    // (transcriptScan.ts), one per view.
    continuation: ((newest) => computed(() => continuationFor(conversation.value.transcript.messages.value, newest)))(newestOf(newestPermission)),
    // The standing version of continueTurn is not here: it is this conversation's answer to the ending's one question
    // (turnBreak.ts), owned by the daemon and read through the agent roster, so it survives this tab closing and
    // cannot disagree with the same switch on the board.
    ...queueReadings(conversation),
    ...failureView(conversation, cardOf),
    ...waitingView(conversation, cardOf),
    // Whether the running turn can actually take words right now.
    steerable: computed(() => conversation.value.selection.steerable.value),
    // What this conversation's runtime can do, from the contract's declared record.
    capabilities: computed(() => conversation.value.selection.capabilities.value),
    activeModel: computed(() => conversation.value.activeModel.value),
    contextUsage: computed(() => conversation.value.contextUsage.value),
    // How much it does before asking (modeOf).
    mode: modeOf(conversation, cardOf, markCard),
    // Turn settings (read+write) the composer binds to a tab; all switchable mid-chat, taking effect at the next send.
    provider: computed<AgentProvider>(() => conversation.value.selection.provider.value),
    selectProvider: (p: AgentProvider): void => {
        conversation.value.selection.apply({ kind: `selectProvider`, provider: p });
        // Refetches since the catalog can be stale (loaded before the account connected); cheap, since the daemon
        // caches it.
        void loadProviderModels(p);
    },
    // Native runtime vs. Claude Code's loop, for codex/grok only; a switch retires the session next send.
    harness: computed<AgentHarness>(() => conversation.value.selection.harness.value),
    model: computed<string>({
        get: () => conversation.value.selection.model.value,
        set: (value) =>
            conversation.value.selection.apply({ kind: `selectModel`, pick: { provider: conversation.value.selection.provider.value, value } }),
    }),
    // The `selectModel` pick holds the whole rule; this adds only the catalog refetch a surface that skipped the picker
    // still needs.
    selectModel: (pick: TurnPick): void => {
        conversation.value.selection.apply({ kind: `selectModel`, pick });
        void loadProviderModels(pick.provider);
    },
    // Shows the effective effort (pick clamped to the model's scale); setting seeds the next new chat too.
    effort: computed<string>({
        get: () => conversation.value.selection.effort.value,
        set: (value) => conversation.value.selection.apply({ kind: `setEffort`, effort: value }),
    }),
    thinking: computed<boolean>({
        get: () => conversation.value.selection.thinking.value,
        set: (value) => conversation.value.selection.apply({ kind: `setThinking`, thinking: value }),
    }),
    // Three values since they answer different questions: what was picked, whether picking is even offered here, and
    // what the last turn actually ran at.
    fast: computed<boolean>({
        get: () => conversation.value.selection.fast.value,
        set: (value) => conversation.value.selection.apply({ kind: `setFast`, fast: value }),
    }),
    fastMode: computed(() => conversation.value.fastMode.value),
    // Account facades: this conversation's pick, plus its provider's connected accounts, for the switcher.
    account: computed<string | undefined>(() => conversation.value.selection.account.value),
    accounts: computed<readonly OauthAccount[]>(() => accountsOf(conversation.value.selection.provider.value)),
    // The account the next turn runs on, and when it reopens (epoch s) while it reads spent with a named reset: what turns
    // Send into a scheduled send (composerIntent). Undefined whenever a plain send is the honest press.
    servingAccount: computed(() => conversation.value.selection.servingAccount.value?.id),
    servingState: computed(() => conversation.value.selection.servingState.value),
    spentReopensAt: computed(() => {
        const state = conversation.value.selection.servingState.value;
        return state !== undefined ? reopensAtOf(state) : undefined;
    }),
    // The role this chat acts as; undefined means anyone, keeping every connected account reachable. Resolved per
    // turn by the daemon, so a switch lands on the next message without a fresh chat.
    actsAs: computed<string | undefined>({
        get: () => conversation.value.selection.actsAs.value,
        set: (value) => {
            conversation.value.selection.apply({ kind: `set`, picks: { actsAs: value } });
        },
    }),
    // Whether this conversation's selection can send: exactly `providerReadyOn` and nothing else, so the composer and
    // the picker can never read this differently.
    connected: computed(() => providerReadyOn(conversation.value.selection.provider.value, conversation.value.selection.harness.value)),
    // Per-tab composer draft (text + attachments); switching tabs swaps to what was typed there.
    draft: computed<string>({
        get: () => conversation.value.draft.value,
        set: (value) => {
            conversation.value.draft.value = value;
        },
    }),
    attachments: computed<PendingAttachment[]>({
        get: () => conversation.value.attachments.value,
        set: (value) => {
            conversation.value.attachments.value = value;
        },
    }),
    // Whether the composer holds anything of its own to send: words, or a staged file.
    staged: computed(() => conversation.value.draft.value.trim().length > 0 || conversation.value.attachments.value.length > 0),
    // Aims the composer at a message already in the transcript, committing nothing until the send. Shared with the
    // transcript (to strike rows the send would replace) rather than kept private to the composer.
    editing: computed<ChatMessage | undefined>(() => {
        const edit = conversation.value.transcript.editing.value;
        return edit === undefined ? undefined : conversation.value.transcript.messages.value.find((message) => message.id === edit.id);
    }),
    // A `booking` rewinds now and books the replacement for later (a picked time, a spent allowance's reopen).
    submitEdit: (text: string, staged?: readonly ChatAttachment[], editorContext?: EditorContext, booking?: TurnBooking): Promise<boolean> => {
        track(`message_edited`, { agent: conversation.value.selection.provider.value });
        return conversation.value.transcript.submitEdit(text, staged, editorContext, booking);
    },
    // The one send path regardless of state: an idle chat starts a turn, a running one takes the message mid-turn, and
    // otherwise the daemon queues it for the next.
    send: (prompt: string, staged?: readonly ChatAttachment[], editorContext?: EditorContext): Promise<void> => {
        // Funnel milestone missed by autocapture (Enter-key sends); PostHog derives "first message" from it.
        track(`message_sent`, { agent: conversation.value.selection.provider.value, queued: conversation.value.turn.streaming.value });
        return conversation.value.turn.say(prompt, staged, editorContext);
    },
    // The queue's door, acting on the message as this window read it, and letting a held queue go. A person's message is
    // edited in the composer: its words are there from the press (TurnClient.unqueue), so the caret goes there with them.
    unqueue: (message: QueuedMessage): Promise<boolean> => {
        const taken = conversation.value.turn.unqueue(message);
        if (message.voice === `person`) {
            focusComposer();
        }
        return taken;
    },
    resumeQueue: (ids?: readonly string[]): Promise<void> => conversation.value.turn.resume(ids),
    // Forks the conversation at `cut` (the index of the first message below the line) into a fresh tab, leaving the
    // source untouched. A cut above a user message reopens that prompt in the new composer instead of sending it.
    forkAt: (cut: number, files: ForkLink["files"]): Conversation | undefined => {
        const source = conversation.value;
        if (cut < 0 || cut > source.transcript.messages.value.length) {
            return undefined;
        }
        // Only the file checkpoint waits for a running turn to end; copying the chat above the cut never blocks on it.
        if (files === `then` && source.turn.streaming.value) {
            return undefined;
        }
        const fork = new Conversation();
        seedFork(fork, source, cut, files);
        // Reopens the cut prompt in the fork's composer when it was the user's, so editing it is one gesture.
        const below = source.transcript.messages.value[cut];
        if (below?.role === `user`) {
            fork.draft.value = below.text;
        }
        setConversations([...conversations.value, fork], fork.conversationId, `fork`);
        track(`conversation_forked`, { agent: fork.selection.provider.value, files, whole: cut === source.transcript.messages.value.length });
        // Returned directly rather than looked up by position: a caller (ChatEditNotice) acts on the fork it just made.
        return fork;
    },
});

export type ConversationView = ReturnType<typeof conversationView>;

// The pane's own view, injected rather than threaded through props, so a tool card in one pane answers for its own
// chat, not the focused one. Absent means mounted outside a pane, a wiring mistake surfaced at mount rather than
// silently rendering the wrong chat.
// `Symbol.for`, not `Symbol()`: a hot reload re-evaluates this module and would mint a fresh key, while the ChatPane
// already mounted still provides the old one, so every row mounted after the reload threw "outside a ChatPane" until a
// hard refresh. The global registry hands back the same symbol to every evaluation.
export const PANE_VIEW: InjectionKey<ConversationView> = Symbol.for(`intentic.chat-pane-view`);
export const usePaneView = (): ConversationView => {
    const view = inject(PANE_VIEW);
    if (view === undefined) {
        throw new Error(`a chat surface was mounted outside a ChatPane`);
    }
    return view;
};

// Singleton per window: a hot-reloaded rerun would mint a second injection key beside the one still in use.
reloadOnHotUpdate(import.meta.url, import.meta.hot);
