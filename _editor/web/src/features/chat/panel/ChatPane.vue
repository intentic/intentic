<script setup lang="ts">
import TourMark from "../../tour/TourMark.vue";
import { Button, Icon, Meter, Notice, ResponsiveOverlay, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, computed, nextTick, provide, ref, shallowRef, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useAgents } from "../../../models/fleet/useAgents";
import { boardPaneView } from "../../../models/fleet/presses/paneView";
import { useChat } from "../../../models/conversations/run/useChat";
import { PANE_VIEW } from "../../../models/conversations/panel/useChat-view";
import { useChatRoute } from "../routing/chatRoute";
import { useTier } from "../../../client/sandbox/useTier";
import { useDriveRefusal } from "../session/driveRefusal";
import AccessNote from "../../../components/access/AccessNote.vue";
import { useAudience } from "../../../app/useAudience";
import { offerWords } from "../../../models/conversations/drafts/offeredWords";
import AttachFiles from "../../computer-files/AttachFiles.vue";
import { useChatAttachments } from "../drafts/useChatAttachments";
import { useComposerVoice, voiceOffered } from "../composer/voice/useComposerVoice";
import { useVoiceTalk } from "../voice/useVoiceTalk";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { useEditorContextChip } from "../composer/useEditorContextChip";
import { useRunThrough } from "../models/run-settings/useRunThrough";
import { isBlocked } from "../../../client/sandbox/connection";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { awayAt } from "../../../client/sandbox/wake/sandboxAway";
import { usePaneAttach } from "./pane/paneAttach";
import { usePaneFocus } from "./pane/paneFocus";
import { usePaneScroll } from "./pane/paneScroll";
import { paneSurface } from "./pane/paneSurface";
import { CHAT_SURFACE } from "../../../models/conversations/tools/chatToolSurface";
import { useSubagentRoster } from "../../../models/fleet/subagentRoster";
import ChatPaneTurns from "./pane/ChatPaneTurns.vue";
import ChatEditNotice from "./pane/ChatEditNotice.vue";
import ChatFreshDraft from "./pane/ChatFreshDraft.vue";
import ChatPaneEmpty from "./pane/ChatPaneEmpty.vue";
import { useComposerSize } from "./pane/composerSize";
import { useComposerControls } from "./pane/composerControls";
import { useComposerSet } from "./pane/composerSet";
import { usePaneLandStrip } from "./landing/paneLandStrip";
import { usePaneRole } from "./pane/paneRole";
import { useComposerSend } from "./pane/composerSend";
import { useLimitResend, useScheduledWays } from "./pane/scheduledSend";
import { useComposerPopovers } from "./pane/composerPopovers";
import { useComposerCommands } from "./pane/composerCommands";
import { useSendCaret, useSendsNow } from "./pane/sendCaret";
import ComposerSendButtons from "./pane/ComposerSendButtons.vue";
import { useComposerKeys, useRecallRing } from "./pane/composerKeys";
import ChatCommandPopover from "../composer/commands/ChatCommandPopover.vue";
import ChatCommandResult from "../composer/commands/ChatCommandResult.vue";
import ChatAgentStatus from "./ChatAgentStatus.vue";
import ChatContinueStrip from "./ChatContinueStrip.vue";
import ChatWayOutStrip from "./endings/ChatWayOutStrip.vue";
import ChatQueue from "../composer/later/ChatQueue.vue";
import ComposerMentionMarks from "../composer/mentions/ComposerMentionMarks.vue";
import ComposerSandboxMark from "../composer/ComposerSandboxMark.vue";
import { provideAskDock } from "./asks/askDock";
import { dockBoxOf, useDockAnswer } from "./dock/dockAnswer";
import ChatDockSeats from "./dock/ChatDockSeats.vue";
import { provideDock } from "./dock/dockSeats";
import ChatFoot from "../transcript/held/ChatFoot.vue";
import ChatAttachmentStrip from "../composer/ChatAttachmentStrip.vue";
import ChatMentionPopover from "../composer/ChatMentionPopover.vue";
import ChatModelPicker from "../models/ChatModelPicker.vue";
import StartChips from "../models/several/StartChips.vue";
import ChatStartsNote from "./several/ChatStartsNote.vue";
import ChatModeMenu from "../models/run-settings/ChatModeMenu.vue";
import { moveHereKey } from "../session/chatPresses";
import { operationAt } from "../../../workbench/operations/operations";
import ChatPlacementMenu from "./ChatPlacementMenu.vue";
import ChatFleetSuggestion from "./fleet/ChatFleetSuggestion.vue";
import ChatPaneNotices from "./ChatPaneNotices.vue";
import ChatPaneDock from "./dock/ChatPaneDock.vue";
import LeakSelectionReport from "./privacy/LeakSelectionReport.vue";
import { provideAccountNudge } from "../accounts/accountNudge";
import ChatPaneStatus from "./ChatPaneStatus.vue";
import ChatRoleMenu from "../roles/ChatRoleMenu.vue";
import ChatSubagentBar from "./subagent/ChatSubagentBar.vue";
import ComposerStrips from "../composer/strips/ComposerStrips.vue";
import ChatUnsentNote from "../composer/unsent/ChatUnsentNote.vue";
import { agentDisplayTitle, keptSeparate } from "../../../models/agent-status/agentStatus-meta";
import { agentSeed } from "../../../models/fleet/useAgents-actions";
import { summonChat } from "../../../models/conversations/run/summon";
import { backTo } from "../../../lib/routes/backTo";
import { here, page } from "../../../lib/routes/links";
import { agentTabOf } from "../../../models/conversations/panel/useChat-reveal";
import { parentCardOf, writesTo, writeTo } from "../../../models/conversations/panel/subagentView";
import ChatRunThroughMenu from "../models/run-settings/ChatRunThroughMenu.vue";
import ComposerEffort from "../composer/ComposerEffort.vue";
import ComposerNextPill from "../composer/next/ComposerNextPill.vue";
import { useComposerNext } from "../composer/next/composerNext";
import ComposerLandPill from "../composer/ComposerLandPill.vue";
import ComposerSettingsButton from "../composer/set/ComposerSettingsButton.vue";
import ComposerStartMenu from "../composer/ComposerStartMenu.vue";
import { useStartFrom } from "../composer/composerStartFrom";
import ComposerModelPill from "../composer/ComposerModelPill.vue";
import ComposerMoreMenu from "../composer/ComposerMoreMenu.vue";
import ComposerSendLater from "../composer/later/ComposerSendLater.vue";
import HeldTurnTimePanel from "./endings/HeldTurnTimePanel.vue";
import { useHeldTurnTime } from "./endings/heldTurnTime";
import ComposerSendSooner from "../composer/later/ComposerSendSooner.vue";
import { waitTargets } from "../composer/later/waitTargets";

// One chat on screen: the transcript, its composer, and the pickers/banners for one conversation (ChatPanel owns
// the surrounding frame — list, pop-out, resize, shell commands). Takes its conversation as a prop rather than
// reading the focused one, and provides `conversationView` once so everything under it answers for the same chat.
// Turns, banners, edit notice and status are components; presses, the control row, the lists and keys are `pane/` composables.

const t = useT();

const props = defineProps<{
    conversation: Conversation;
    // The pane the keyboard acts on; only the focused pane answers the shell's caret-focus signal.
    focused: boolean;
    // Whether this pane's column can be closed back into a single view; decided by the panel, not this chat.
    closable: boolean;
    // This pane is the quick bar's scratch pad (ChatQuickBar): the composer alone, so writing from another area is this
    // chat's own composer rather than a second one. The turns are withheld, never the chat: the stream, the draft and
    // every pick are the same conversation the full surface shows. So is everything the pad has no reader for, over a
    // page they are looking at: the status row, the cards waiting on them, what the turn left running, and the
    // overflow and hands-free voice. The model and its effort stay, since they decide how the agent answers, and a
    // control set away from its default still rides the row, since it changes what Send does.
    strip?: boolean;
    // What an empty box asks for, in place of the composer's own invitation: Home's room (the `room` slot), and the phone
    // board's line, which asked it already (`sheet`).
    invite?: string;
    // This pane is a new agent's composer unrolled over the phone's board (BoardAsk.vue): alone as the scratch pad is, and
    // with everything a first message chooses, which the pad leaves to the chat (whose work it opens on, where it runs, the
    // settings, hands-free voice).
    sheet?: boolean;
}>();
// HOME'S ROOM (features/home/room/HomeRoom.vue) is this pane with something else where the messages stand: its own list of
// what the person asked for, a line at the head of the box and one under it. The chat is the same, down to the draft and
// the cards waiting on them; only the transcript and what reads it are withheld, as they are from the strip.
const slots = defineSlots<{
    room?: (view: { readonly first: { unset: boolean; providerName: string; plain: boolean; onCompose: (prompt: string) => void } }) => unknown;
    ear?: () => unknown;
    foot?: (line: { readonly block: string | undefined }) => unknown;
}>();
const inRoom = computed(() => slots.room !== undefined);
// Working in a pane focuses it (a click, or the caret arriving via Tab or a closed picker); the × ends the column.
// `talk`, from the room: an ask is wanted where it was made, which is the conversation's own page.
const emit = defineEmits<{ focus: []; close: []; talk: [] }>();

// The composer without its conversation, on either surface that draws it so.
const alone = computed(() => props.strip === true || props.sheet === true);
const withheldTurns = computed(() => alone.value || inRoom.value);

// The prop as a ref, for the view and composables that follow this pane from one chat to the next.
const chat = computed(() => props.conversation);
const paneView = boardPaneView(chat);
provide(PANE_VIEW, paneView);
// A failure that comes back the same however often it is sent (wayOut.ts): its ways out stand where Continue would.
const { messages, streaming, turnStoppable, ending, mode, provider, model, draft, attachments, staged, connected, editing, wayOut } = paneView;
const { reachable, connection } = useSandbox();
// The daemon refused this account outright, unlike "not connected yet": waiting won't fix it.
const denied = computed(() => connection.value.failure?.kind === `forbidden`);
const blocked = computed(() => connection.value.failure !== undefined && isBlocked(connection.value.failure));
const { mobile } = useDevice();
const router = useRouter();
const { isGuest, canShip } = useTier();
const readOnly = useDriveRefusal(() => props.conversation.conversationId); // a viewer, a writer with agents off, a seal read-only: one quiet line
// Plain words name the assistant and simplify shaping controls. Model and effort remain available to non-guests
// in either audience: the way somebody reads the app does not decide which model they can use.
const { maker } = useAudience();
const plainWords = computed(() => maker.value || isGuest.value);

const scroller = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const input = ref<HTMLTextAreaElement | null>(null);
// The sticky footer, textarea included: its chrome's height is what's left for the box to grow into.
const footer = ref<HTMLElement | null>(null);
// The pill anchors the model panel, so a popped-out window's overlay still lands on it.
const modelPill = ref<InstanceType<typeof ComposerModelPill>>();
// The mode's own pill, on the row only for an agent on this computer; elsewhere the mode is one of the settings.
const modePill = ref<HTMLElement>();
// Only the menu can show the full refusal. Reading here leaves the receipt for a move that ends with the menu closed.
const placementMove = computed(() => operationAt(moveHereKey(props.conversation.conversationId)));
// The settings' button, which its menu and every picker a row hands off to open over; or the box itself, where there is no
// button (the scratch pad with nothing set) and a picker is reached another way (a `/` command).
const settings = ref<InstanceType<typeof ComposerSettingsButton>>();
const composerForm = ref<HTMLElement>();
const settingsAnchor = computed(() => settings.value?.el ?? composerForm.value);
const mentionPopover = ref<InstanceType<typeof ChatMentionPopover>>();
const commandPopover = ref<InstanceType<typeof ChatCommandPopover>>();
usePaneAttach({ conversation: () => props.conversation, focused: () => props.focused, streaming });
// A SPAWNED SUBAGENT'S CHAT: its parent directs it, so the subagent bar takes the composer's place, until the parent leaves the fleet (parentCardOf).
const { agentById, fleet } = useAgents();
const card = computed(() => agentById(props.conversation.conversationId));
const subagentOf = computed(() => {
    const parent = parentCardOf(card.value, agentById);
    return parent === undefined || card.value === undefined || writesTo(props.conversation) ? undefined : { parent, child: card.value };
});
// Whether the box itself is drawn: not where the subagent bar or a reader's read-only line stands in its place.
const composing = computed(() => subagentOf.value === undefined && readOnly.value === undefined);
// Back to the parent, in this chat's own column: the child was a look, and the column goes back to whose it is. On a
// phone the column is the child's own screen, so the parent's is the one gone back to.
const backToParent = (): void => {
    const parent = subagentOf.value?.parent;
    if (parent !== undefined) {
        summonChat({ kind: `reveal`, verb: `focus`, entries: [agentTabOf(agentSeed(parent))], focus: parent.id, caret: false });
        if (mobile.value) {
            backTo(router, here(page.agent(parent.id)));
        }
    }
};

// The roster the board's trays read too (one cache), so a subagent's card says how it is doing after its turn stopped.
const { sessions: subagents } = useSubagentRoster();
provide(CHAT_SURFACE, paneSurface(() => props.conversation, router, () => subagents.value));

const { composerCap, grow } = useComposerSize({ scroller, footer, input });
const { pin } = usePaneScroll({
    scroller,
    content,
    conversationId: () => props.conversation.conversationId,
    bare: () => alone.value,
    messageCount: () => messages.value.length,
    streaming,
    grow,
});
const dock = provideDock(() => props.conversation.conversationId); // which one line stands over the composer
const askDock = provideAskDock({ view: paneView, canDrive: () => readOnly.value === undefined, pin, box: () => dock.box.value, raise: () => dock.pick(`ask`), toChat: () => (inRoom.value ? () => emit(`talk`) : undefined) }); // every ask, for the dock over the composer and the rows it stubs
const { takeFocus, closeHint } = usePaneFocus({
    focused: () => props.focused,
    raise: () => emit(`focus`),
    composerFocus: useChat().composerFocus,
    connected,
    mobile,
    input,
    grow,
});

// The badge for what the next message runs through: a loop, a workflow, or nothing.
const runThrough = useRunThrough(chat, { reachable, connected, staged, draft });
const {
    open: runThroughOpen,
    state: runThroughState,
    workflow: pickedWorkflow,
    workflowFailure,
    loopFailure,
    pickLoop,
    pickWorkflow,
    manage: manageRunThrough,
} = runThrough;
const steered = computed(() => pickedWorkflow.value !== undefined);
const startFrom = useStartFrom(() => props.conversation);
// What the next message starts from: said where the chat is large, and never on the scratch pad or to a guest.
const nextStart = useComposerNext(paneView, card, () => props.strip === true || isGuest.value || runThroughState.value !== `idle`);

const controls = useComposerControls({
    conversation: () => props.conversation,
    startFrom,
    mode,
    provider,
    model,
    runThrough,
    steered,
    editing,
    plain: plainWords,
    guest: isGuest,
});
const {
    modelOpen,
    modeOpen,
    roleOpen,
    placementOpen,
    laterOpen,
    moreOpen,
    voiceAgent,
    landing,
    controlSituation,
    conversationBox,
    remote,
    pairedRunners,
    placementShown,
    modelReading,
    modelLabelText,
    providerName,
    modeLabel,
    modeIcon,
    inRow,
    moreRows,
    laterOffered,
    openFromMore,
} = controls;
// What an agent's card is called, for a message booked to wait on it.
const titleOf = (conversationId: string): string | undefined => {
    const agent = agentById(conversationId);
    return agent === undefined ? undefined : agentDisplayTitle(agent);
};
// The start of several whose settings a press on its chip opens the model picker at.
const modelAt = shallowRef<Conversation>();
const openModelAt = (start: Conversation): void => {
    modelAt.value = start;
    modelOpen.value = true;
};
watch(modelOpen, (open) => {
    if (!open) {
        modelAt.value = undefined;
    }
});
// The send's caret menu opened for a time of the reader's own ("Another day or time" in the quick pick) opens on its picker.
const laterCustom = ref(false);
watch(laterOpen, (open) => {
    if (!open) {
        laterCustom.value = false;
    }
});

// Files staged for the next turn; bytes go to the conversation's own box and path.
const staging = useChatAttachments({ attachments, connected, at: conversationBox });
const { dragDepth } = staging;

// The chip offering the file the user is looking at, only for a conversation running where that file lives.
const editorContextChip = useEditorContextChip(() => draft.value);
const { target: editorTarget, include: includeEditorContext, label: editorChipLabel, forSend: editorContextForSend } = editorContextChip;
const editorChip = computed(() => editorTarget.value !== undefined && !remote.value);
// The chip row above the text. Its gap to the text is its own bottom padding rather than the textarea's top: that one
// scrolls away with a draft past the box's height, and the first line then ran into the chips.
const chipRow = computed(() => attachments.value.length > 0 || editorChip.value);

// What the daemon reads the sent message as opening this chat on, asked once on a turnless chat (chatRoute.ts).
const chatRoute = useChatRoute(() => props.conversation);
const { roles, roleFace, roleName, roleNotice, pickRole } = usePaneRole({
    conversation: () => props.conversation,
    route: chatRoute,
    isGuest,
    picked: () => {
        roleOpen.value = false;
    },
});

// The strip over the box says "Kept separate" itself, beside the press that lands the work.
const landStrip = usePaneLandStrip(chat, streaming);
const landSaid = computed(() => landStrip.value?.strip.kind === `ready` && keptSeparate(landStrip.value.agent));
const {
    set: setControls,
    said: saidControls,
    hint: settingsHint,
    press: pressSet,
    clear: clearSet,
} = useComposerSet({
    conversation: () => props.conversation,
    controls,
    mode,
    startFrom,
    runThrough,
    role: { face: roleFace, name: roleName, pick: pickRole },
    move: placementMove,
    landSaid,
    steered,
    reachable,
});

const history = useRecallRing(() => props.conversation);
// The question over the box, which what is in it is the reply to.
const dockAnswer = useDockAnswer({
    view: paneView,
    dock,
    asks: askDock,
    taken: () => !composing.value || voiceAgent.value || runThroughState.value !== `idle`,
});
// This chat's answer to a spent allowance, which a scheduled press sets and a stopped turn's bare press may find set.
const limitResend = useLimitResend(() => props.conversation);
// The composer's own `/` commands (`/usage`, `/model`, `/clear`…) answer here, ahead of the send, and never reach the agent.
const commands = useComposerCommands({ view: paneView, modelOpen, voiceAgent, history, grow });
const composerSend = commands.intercept(useComposerSend({
    view: paneView,
    voiceAgent,
    editorContext: { include: includeEditorContext, forSend: editorContextForSend },
    runThrough,
    route: chatRoute,
    history,
    away: computed(() => awayAt(props.conversation.box.value)),
    canDrive: computed(() => readOnly.value === undefined),
    mobile,
    words: computed(() => ({
        provider: providerName.value,
        // A never-answered prompt's edit replaces only itself, whatever notices of refused attempts sit under it.
        editDropped: props.conversation.transcript.editAnswered.value ? props.conversation.transcript.doomed.value.size : 1,
        plain: plainWords.value,
        invite: props.invite,
    })),
    pin,
    refocus: () => {
        grow();
        input.value?.focus();
    },
    // Provided to the notices above the composer, whose way on it shakes (accountNudge.ts).
    nudgeConnect: provideAccountNudge(),
    armLimitResend: limitResend.arm,
    limitArmed: limitResend.armed,
    laterOffered,
    dockAnswer,
    titleOf,
}));
const {
    intent,
    replies,
    waits,
    bookable,
    scheduledLabel,
    scheduledKind,
    scheduledIcon,
    scheduledWhen,
    retimes,
    appointed,
    continueStrip,
    continueOffer,
    continueName,
    continueLaterOffered,
    continueLater,
    pickUpPressable,
    spentUntil,
    atReopen,
    canSend,
    statusBlock,
    anyway,
    sendShown,
    composerPlaceholder,
    sendHint,
    starts,
    stopLabel,
    stopHint,
    submit,
    held,
    dropHeld,
    continueTurn,
    approvePlan,
    keepPlanning,
} = composerSend;
dock.box.value = dockBoxOf(dockAnswer, composerSend);

// A spent account turns Send into a schedule; the caret beside it offers the ways that skip the wait.
const scheduledWays = useScheduledWays({
    conversation: () => props.conversation,
    waits,
    anyway,
    serving: paneView.servingAccount,
    accounts: paneView.accounts,
    submit,
    open: laterOpen,
});

// The row's density cutoffs assume the round send press. A labelled schedule press, a Reply, what the message starts from or a home's landing adds width
// to the right group, so the model's name drops at a wider container before the row breaks in two.
const wideActions = computed(
    () => landing.home.value !== undefined || nextStart.shown.value || (sendShown.value && ((scheduledLabel.value ?? ``) !== `` || starts.value > 1 || (replies.value && staged.value))),
);
// The model pill whose words are its meaning, kept at every width: the press to choose one (see the pill's own note in the
// template).
const pillNamed = computed(() => modelReading.value.unset);
// A first task pressed in the empty chat (first/FirstTasks.vue): into the box, for the reader to change and send.
const composeStarter = (prompt: string): void => {
    offerWords(props.conversation, prompt);
    void nextTick(() => {
        grow();
        input.value?.focus();
    });
};
// A narrow composer gives the mic and Send one slot (`composer-yields` hides the other there): Send steps aside while there is
// nothing to send and the mic is there to take it, since a greyed Send is the row's one press that does nothing.
const micShares = computed(() => !props.strip && !staged.value);
// An empty box is as tall as its placeholder, and the placeholder changes under it (a plan waiting, a turn going live), so
// it is measured again then: sized for the old one, a phone's two-line ask is cut off after its first line.
watch(composerPlaceholder, () => grow(), { flush: `post` });
const { fallbackName, canReset, resetting, note: waysNote, sendOnFallback, resetAndSend } = scheduledWays;
// The ways around a spent allowance each send what is in the box sooner, so they stand only while the box holds
// something: on an empty box they were a greyed control beside a press they could not help, and a stopped turn's own
// ways on are the strip's above. A reset that opened nothing leaves its reason there.
const resetOffered = computed(() => canReset.value && reachable.value);
const sendsNow = useSendsNow({ staged, scheduledKind, spentUntil });
const hasWays = computed(() => staged.value && (sendsNow.value || fallbackName.value !== undefined || resetOffered.value || waysNote.value !== undefined));

// THE SEND IS ONE SPLIT BUTTON. The press sends now, as Enter does; the caret beside it is when else: a reset, an hour, a day,
// another agent's land (ComposerSendLater), and around a spent allowance the ways that make room now. A pick in that menu
// is the send itself, booked for it, so no pill beside the send repeats the time and no second press confirms it. The
// press shows a time only when the words came back with one (Edit on a booked message, a typed token), and then its
// press books it again, the menu then sending them now. The caret stands once there is something to send, as the ways do; on an empty box the press is the strip's (continue now, or at the reopen), and the caret then books that same
// Continue for later instead (continueLater), so a paused chat can be picked up at a time of the reader's choosing.
const sendCaret = ref<HTMLElement>();
// The caret is a kit Button, so its template ref is the component: the menu anchors to (and hands focus back to) its element.
const holdSendCaret = (drawn: Element | ComponentPublicInstance | null): void => {
    const element = drawn instanceof Element ? drawn : drawn?.$el;
    sendCaret.value = element instanceof HTMLElement ? element : undefined;
};
// A booking replaces any press that opens or joins a turn, an armed edit included: never words placed as the agent's,
// plan notes or a card's answer (composerIntent.ts bookable).
const laterShown = computed(() => laterOffered.value && bookable.value);
const caretShown = computed(() => connected.value && sendShown.value && (staged.value ? laterShown.value || hasWays.value : laterShown.value && continueLaterOffered.value));
// On an empty box over a turn a spent allowance holds, the caret sets when that turn goes (heldTurnTime.ts).
const heldTurn = useHeldTurnTime(paneView);
const setsHeldTurn = computed(() => heldTurn.settable.value && laterOffered.value && !staged.value);
const stripShown = computed(() => continueStrip.value && wayOut.value === undefined && composing.value && !props.strip);
const { sendAt, sendNow } = useSendCaret({
    conversation: () => props.conversation,
    open: laterOpen,
    shown: caretShown,
    staged,
    continueLaterOffered,
    continueLater,
    submit,
});

// Hands-free voice: the mic, and what the pause does; below the send, since the pause is the send.
// Words heard while a card waits answer the card, said out loud by the talking half below (useVoiceTalk).
const voice = useComposerVoice({
    draft: props.conversation.draft,
    reachable,
    manages: canShip,
    grew: grow,
    send: submit,
    intercept: (heard) => talk.intercept(heard),
});
// The agent answering out loud while hands-free is on: its reply said short, a card it waits on put to the person.
const voiceSettings = useSandboxSettings().settings;
const talk = useVoiceTalk({
    voice,
    messages,
    streaming,
    awaitingDecision: paneView.awaitingDecision,
    conversationId: () => props.conversation.conversationId,
    reply: (requestId, answer) => props.conversation.requests.reply(requestId, answer),
    settings: computed(() => voiceSettings.value?.voice),
});
const {
    on: voiceOn,
    state: voiceState,
    level: voiceLevel,
    buttonHint: voiceHint,
    failure: voiceFailure,
    setup: voiceSetup,
    toggle: toggleVoice,
} = voice;
// Leaving exits hands-free, so a mic isn't left recording a pane nobody's looking at; the draft is untouched.
watch(() => props.focused, (focused) => {
    if (!focused) {
        voice.leave();
    }
});

const popovers = useComposerPopovers({
    view: paneView,
    commands: commands.rows,
    input,
    grow,
    roles,
    pickRole,
    placement: { remote, shown: placementShown, runners: pairedRunners },
    steered,
    isGuest,
    later: {
        offered: laterOffered,
        targets: computed(() =>
            waitTargets(fleet.value, props.conversation.conversationId, landing.sandboxLands.value).map(({ agent }) => ({
                id: agent.id,
                title: agentDisplayTitle(agent),
            })),
        ),
        open: () => {
            laterCustom.value = true;
            laterOpen.value = true;
        },
    },
    landing,
});
const { syncCaret, activeMention, commandMatches, filesOffered, quickSources, mentionOpen, commandOpen, flashed, flash, pickMention, pickCommand } =
    popovers;
const { onKeydown, onInput, composerHint } = useComposerKeys({
    view: paneView,
    input,
    history,
    popovers,
    lists: { mention: mentionPopover, command: commandPopover },
    // While the agent speaks, the slot says so and how to stop it.
    voice: { ...voice, slotHint: computed(() => talk.hint.value ?? voice.slotHint.value) },
    mobile,
    grow,
    send: composerSend,
});
const laterPanel = ref<InstanceType<typeof ComposerSendLater>>();
// The line this composer unrolled from has a mic of its own, whose press is this one's.
defineExpose({ listen: toggleVoice });
</script>

<!-- Everything the panel's chat list is not; carries the @container so composer density keys off this pane's own share of the width, not the panel's. -->
<!-- Kept outside the template: a comment inside it makes this multi-root, and dev patches a multi-root subtree
     unoptimized — every slotted child, including all six closed composer menus, redraws on every keystroke. -->
<template>
    <div
        class="chat-pane @container relative flex min-h-0 min-w-0 flex-1 flex-col"
        :class="{ 'chat-pane-on': focused, 'chat-pane-room': inRoom }"
        @pointerdown="takeFocus"
        @focusin="takeFocus"
        @dragenter="staging.onDragEnter"
        @dragover.prevent
        @dragleave="staging.onDragLeave"
        @drop.prevent.stop="staging.onDrop"
    >
        <div
            v-if="dragDepth > 0"
            class="pointer-events-none absolute inset-1 z-30 rounded-xl border-2 border-dashed border-primary-500 bg-primary-500/10"
        ></div>
        <!-- Floats over the transcript's corner rather than a header, since a pane has no header of its own. -->
        <button
            v-if="closable"
            type="button"
            class="touch-target absolute top-2 right-2 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg bg-card/70 text-subtle backdrop-blur-sm transition-colors hover:bg-overlay hover:text-content"
            v-tooltip.bottom="closeHint"
            :aria-label="t(`chat.chatPane.closePane`)"
            @pointerdown.stop
            @focusin.stop
            @click.stop="emit(`close`)"
        >
            <Icon name="times" class="text-2xs" />
        </button>
        <!-- One scroller for the transcript and the composer under it, so the composer's height is reserved by layout, not measured back into it. -->
        <!-- The gap below the composer is the footer's own padding, inside the scroller: a margin outside it cut the composer's shadow off flat at the card's
             edge. On a desktop it runs 8px on under the status bar (ChatPaneStatus's `-mt-2`), since the shadow reaches ~22px down. -->
        <!-- `.chat-scroller` is the IntersectionObserver root each prompt uses to tell if it's pinned. Never a flex column growing inside another, whose layout Chromium cannot reuse: one key typed laid out all 214 rows of a long chat again (2026-12-22). -->
        <div ref="scroller" data-opens-at-end :class="['chat-scroller flex-1', alone ? 'overflow-visible' : inRoom ? 'overflow-hidden' : 'overflow-x-hidden overflow-y-auto']">
            <div ref="content" class="flex min-w-0 flex-col" :class="inRoom ? 'h-full' : 'min-h-full'">
                <!-- The scratch pad withholds the turns, so no message component mounts and the scroller shrinks to the composer. -->
                <ChatPaneTurns v-if="!withheldTurns" :appointed="appointed && stripShown">
                    <template #empty>
                        <ChatPaneEmpty :unset="modelReading.unset || starts > 1" :provider-name="providerName" :plain="plainWords" @compose="composeStarter" />
                    </template>
                </ChatPaneTurns>
                <slot name="room" :first="{ unset: modelReading.unset, providerName, plain: plainWords, onCompose: composeStarter }" />

                <!-- The composer and its gating notices; last row of the transcript, stuck to the bottom edge, rather than a separate band.
                     A floor of the notification lane (laneSeat.ts), which stands above it where a narrow window puts it in the lane's column. -->
                <div
                    ref="footer"
                    data-lane-floor
                    class="chat-footer sticky bottom-0 z-10 mx-auto flex w-full max-w-[calc(var(--chat-measure,48rem)+3rem)] flex-col gap-2"
                    :class="alone ? 'chat-footer-strip' : ['px-2', inRoom ? 'pt-0' : 'pt-3', mobile ? 'pb-2' : connected ? 'pb-5' : 'pb-3']"
                >
                    <!-- The composer stands whatever this chat can send with (no model: ChatPaneNotices), unless the reader cannot drive. -->
                    <Notice v-if="denied" tone="danger">{{ t(`chat.chatPane.googleAccountNoAccess`) }}</Notice>
                    <Notice v-else-if="blocked" tone="info" icon="clock">{{ t(`chat.chatPane.chatAvailableAfterSandbox`) }}</Notice>
                    <template v-if="!blocked">
                        <!-- THE STRIPS OVER THE BOX, one at a time by priority, the rest an icon each (ComposerStrips, composerStrips.ts): each strip still decides for itself whether it has anything to say. -->
                        <ComposerStrips :dock="dock">
                            <template #rail><ChatDockSeats /></template>
                            <!-- An armed edit, and the two ways out of it. -->
                            <template #edit><ChatEditNotice v-if="composing" /></template>
                            <template #unsent><ChatUnsentNote v-if="composing" /></template>
                            <!-- The conversations this chat's message was to start beside it and that did not. -->
                            <template #starts><ChatStartsNote v-if="composing" /></template>
                            <!-- What a `/` command the composer answered itself says back (ChatCommandResult). -->
                            <template #command><ChatCommandResult v-if="composing" /></template>
                            <!-- THE DOCK: everything the chat offers to press, one line of it at a time, joined to the box under it (ChatPaneDock): the turn that stopped and the way on (ChatContinueStrip), or out of a wall a press would only hit again (ChatWayOutStrip), a subagent's bar carrying its own. -->
                            <template #dock>
                                <ChatPaneDock :quick="strip" :lists="inRoom" :can-drive="!readOnly" :joined="composing && !alone && !inRoom" @approve="approvePlan()" @keep-planning="keepPlanning()" @sent="pin()">
                                    <ChatWayOutStrip v-if="wayOut !== undefined && !subagentOf && !strip && !readOnly" :way-out="wayOut" />
                                    <ChatContinueStrip
                                        v-if="!subagentOf && !strip && !readOnly"
                                        :visible="stripShown"
                                        :ready="pickUpPressable"
                                        :enter-continues="continueOffer"
                                        :spent-until="spentUntil"
                                        :at-reopen="atReopen"
                                        :times="laterOffered"
                                        @continue="continueTurn"
                                        @continued="pin()"
                                    />
                                </ChatPaneDock>
                            </template>
                            <!-- Whether this chat can send: the account gate, the privacy shield, a credential to renew (ChatPaneNotices). -->
                            <template #gate><ChatPaneNotices /></template>
                            <!-- A fresh session not sent yet: whose work it opens on, what it is for, and the way back to a plain chat. -->
                            <template #fresh><ChatFreshDraft v-if="composing && !strip" /></template>
                            <!-- What waits for the next turn: the conversation's queue, the same in every window. What the queue holds is drawn
                                 at the transcript's foot (ChatPaneTurns); with no transcript, here, a line each. -->
                            <template #queue>
                                <ChatFoot v-if="composing && withheldTurns" compact />
                                <ChatQueue v-if="composing" />
                            </template>
                            <!-- A new chat while this machine is busy and another of the owner's has room: the offer, or the move already made (ChatFleetSuggestion). -->
                            <template #fleet><ChatFleetSuggestion v-if="composing && !strip" :conversation="conversation" @placed="flash(`placement`)" /></template>
                            <!-- What the runtime's extensions show while the turn runs: a status line each, gone when it ends (ChatAgentStatus). -->
                            <template #status><ChatAgentStatus v-if="!alone && !subagentOf" /></template>
                        </ComposerStrips>
                        <!-- A spawned subagent's chat: the bar in the composer's place, whose each press is the parent's, a stop, or the continue that undoes one. -->
                        <ChatSubagentBar
                            v-if="subagentOf"
                            :child="subagentOf.child"
                            :parent-title="agentDisplayTitle(subagentOf.parent)"
                            :provider="subagentOf.parent.provider"
                            :stoppable="turnStoppable && !ending && !readOnly"
                            :continuable="continueOffer && !readOnly"
                            @back="backToParent()"
                            @stop="paneView.stop()"
                            @continue="continueTurn()"
                            @write="writeTo(conversation)"
                        />
                        <AccessNote v-else-if="readOnly" :reason="readOnly" :place="t(`shared.chat`)" class="px-1 py-1.5" />
                        <template v-else>
                            <!-- The whole box changes standing when the agent's voice is armed (.composer-voice); being in this mode by accident is the one mistake worth painting. -->
                            <form
                                ref="composerForm"
                                class="relative flex flex-col"
                                :class="[sheet ? `` : `ui-field-shell composer-frame rounded-2xl border-line-strong bg-overlay shadow-lg`, { 'composer-voice': voiceAgent }]"
                                @submit.prevent="submit()"
                            >
                                <!-- The getting-started mark for the first agent, on the composer that sends it; the board's slot outranks it when both are on screen. -->
                                <slot name="ear" />
                                <TourMark v-if="!strip" step="agent" place="composer" :priority="2" side="top" class="absolute -top-2 right-3 z-10" />
                                <ChatMentionPopover
                                    v-if="mentionOpen"
                                    ref="mentionPopover"
                                    :query="activeMention?.query ?? ''"
                                    :sources="quickSources"
                                    :files-offered="filesOffered"
                                    @pick="pickMention"
                                />
                                <ChatCommandPopover v-if="commandOpen" ref="commandPopover" :commands="commandMatches" @pick="pickCommand" />
                                <ChatAttachmentStrip
                                    v-if="chipRow"
                                    :attachments="attachments"
                                    staged
                                    class="flex-wrap px-3 pt-3 pb-2"
                                    @remove="staging.remove"
                                >
                                    <!-- "I am looking at this", not an attachment: the eye and "Viewing" set it apart from files. -->
                                    <button
                                        v-if="editorChip"
                                        v-tooltip.top="editorContextChip.hint.value"
                                        type="button"
                                        :class="
                                            ui.chip({ on: includeEditorContext }, !includeEditorContext && `border-dashed border-line`)
                                        "
                                        @click="includeEditorContext = !includeEditorContext"
                                        :aria-pressed="includeEditorContext"
                                        :aria-label="t(`chat.chatPane.viewingLabel`, { file: editorChipLabel })"
                                    >
                                        <Icon name="eye" class="shrink-0 text-2xs" />
                                        <span class="max-w-44 truncate"
                                            ><span class="text-muted">{{ t(`chat.chatPane.viewing`) }}</span> {{ editorChipLabel }}</span
                                        >
                                    </button>
                                </ChatAttachmentStrip>
                                <!-- A new chat on several models: each start by its model, over the words they all get. A press opens its settings. -->
                                <StartChips v-if="starts > 1" :conversation="conversation" class="px-3" :class="chipRow ? `pb-2` : `pt-3 pb-2`" @open="openModelAt" />
                                <!-- The composer uses transcript body sizing on desktop; sent @-mentions are marked behind its words. -->
                                <div class="relative">
                                    <ComposerMentionMarks v-if="draft.includes('@')" :text="draft" :input="input" />
                                    <textarea
                                        ref="input"
                                        rows="1"
                                        v-model="draft"
                                        name="draft"
                                        :placeholder="composerPlaceholder"
                                        class="peer field-bare field-sizing-content relative block w-full resize-none overflow-y-auto px-4 pb-3 placeholder-shown:pr-11 leading-relaxed md:text-xs"
                                        :class="chipRow || starts > 1 ? `pt-1` : `pt-3`"
                                        :style="{ maxHeight: `${composerCap}px` }"
                                        @input="onInput"
                                        @keydown="onKeydown"
                                        @keyup="syncCaret"
                                        @click="syncCaret"
                                        @paste="staging.onPaste"
                                    ></textarea>
                                    <ComposerSandboxMark :box="conversation.box.value" :class="chipRow || starts > 1 ? `top-1` : `top-3`" />
                                </div>

                                <!-- The control row keeps model controls and actions in separate groups. -->
                                <!-- In a narrow composer the model is its glyph alone, as square as the presses beside it (the name is in its
                                 label and its sheet), and the mic and Send share one slot. The groups can wrap when enlarged text needs
                                 more room. -->
                                <div
                                    class="flex flex-wrap items-center gap-x-1 gap-y-1.5 px-2.5 pb-2.5 @max-md:gap-x-0.5 @max-md:px-2 @max-md:pb-2"
                                >
                                    <!-- Workflow sends disable controls that do not affect the workflow step. -->
                                    <!-- `min-w-0` lets the model name truncate first, since it's the one shrinkable middle in the row. -->
                                    <div class="flex min-w-0 items-center gap-1 @max-md:shrink-0 @max-md:gap-0.5">
                                        <!-- With nothing that could run here there is no provider to announce: the name is the press itself, and it
                                             keeps its label at every width. A narrow composer drops a model's name to its logo and still reads;
                                             dropping "Choose a model" leaves a bare glyph with nothing saying to press it. -->
                                        <!-- Model and effort belong in either audience's row. A guest's model is the assistant it was handed,
                                             so neither control is theirs; ComposerEffort handles models and runtimes with no effort to pick. -->
                                        <ComposerModelPill
                                            v-if="!isGuest"
                                            ref="modelPill"
                                            :conversation="conversation"
                                            :class="{
                                                'composer-steered': pickedWorkflow !== undefined,
                                                'composer-flash': flashed === 'model',
                                                'composer-glyph': !pillNamed,
                                            }"
                                            :disabled="pickedWorkflow !== undefined"
                                            :expanded="modelOpen"
                                            :aria-label="
                                                pillNamed
                                                    ? modelLabelText
                                                    : t(`chat.chatPane.providerModel`, { providerName, modelLabelText })
                                            "
                                            :label-class="pillNamed ? `` : wideActions ? `@max-xl:hidden` : `@max-md:hidden`"
                                            @click="modelOpen = !modelOpen"
                                        />

                                        <ComposerEffort
                                            v-if="!isGuest && !modelReading.unset && starts === 1"
                                            :conversation="conversation"
                                            :class="{ 'composer-steered': pickedWorkflow !== undefined, 'composer-flash': flashed === 'effort' }"
                                            :disabled="pickedWorkflow !== undefined"
                                            label-class="@max-lg:hidden"
                                        />
                                    </div>

                                    <!-- How the turn is shaped, and the press that sends it — the group holding the right edge. In a narrow composer it
                                         takes the room the model leaves and the settings' name is cut to fit; it wraps only once enlarged text
                                         leaves less than its basis. -->
                                    <div
                                        class="ml-auto flex flex-wrap items-center justify-end gap-x-1 gap-y-1.5 @max-md:min-w-0 @max-md:flex-1 @max-md:basis-40 @max-md:flex-nowrap @max-md:gap-x-0.5"
                                    >
                                        <!-- What stands on the row by itself, set or not: no box of its own on a wide row, a strip that scrolls
                                             sideways in a narrow one. What is set away from its default is on the settings button (ComposerSettingsButton). -->
                                        <div
                                            class="composer-chips scrollbar-none contents @max-md:flex @max-md:min-w-0 @max-md:items-center @max-md:gap-0.5 @max-md:overflow-x-auto"
                                        >
                                            <!-- With an agent on this computer the mode is a standing control and keeps its word in a narrow row:
                                                 nothing else says whether the next command asks first. Elsewhere the mode is one of the settings. -->
                                            <button
                                                v-if="inRow.mode && controlSituation.computer"
                                                ref="modePill"
                                                type="button"
                                                class="composer-ghost h-8 shrink-0 gap-1.5 px-2.5 text-2xs font-medium whitespace-nowrap max-md:h-11"
                                                :class="{ 'composer-steered': pickedWorkflow !== undefined }"
                                                :disabled="pickedWorkflow !== undefined"
                                                @click="modeOpen = !modeOpen"
                                                :aria-expanded="modeOpen"
                                                :aria-label="plainWords ? t(`chat.composerMore.plain.mode`) : t(`chat.words.agentMode`)"
                                            >
                                                <Icon :name="modeIcon" class="text-2xs text-link" />
                                                <span>{{ modeLabel }}</span>
                                                <Icon name="chevron-down" class="text-2xs text-subtle @max-md:hidden" />
                                            </button>

                                            <ComposerNextPill :next="nextStart" :steered="steered" :plain="plainWords" />

                                            <!-- A home's landing, which is nobody's to answer: said on the row, never pressed. -->
                                            <ComposerLandPill v-if="landing.home.value !== undefined && !inRoom" :home="landing.home.value" :plain="plainWords" />
                                        </div>

                                        <!-- Files from this device or a connected computer; the same chips as a drop or a paste. -->
                                        <AttachFiles
                                            :label="t(`chat.chatPane.attachFiles`)"
                                            :disabled="!connected"
                                            :computers="staging.takesComputerFiles.value"
                                            @files="staging.attachAll"
                                            @computer-files="staging.attachComputerFiles"
                                        />

                                        <!-- Where it runs, who it acts as, what it goes through: whatever is off its default by name, and the way to
                                             all of them. The scratch pad has it only while there is something to say. -->
                                        <ComposerSettingsButton
                                            v-if="setControls.length > 0 || (moreRows.length > 0 && !strip)"
                                            ref="settings"
                                            :said="saidControls"
                                            :label="plainWords ? t(`chat.chatPane.plain.moreSettings`) : t(`chat.chatPane.moreComposerSettings`)"
                                            :hint="settingsHint"
                                            :expanded="moreOpen"
                                            :flashed="saidControls.some(({ key }) => key === flashed)"
                                            :yields="nextStart.shown.value"
                                            @click="moreOpen = !moreOpen"
                                        />

                                        <!-- Hands-free voice: one tap arms it, and the pause is the send (useComposerVoice). A narrow composer gives it
                                             and Send one slot between them, the way a phone's messengers do: the mic while there is nothing to send,
                                             Send from the first keystroke, and the mic again for as long as it is listening. -->
                                        <button
                                            v-if="!strip && voiceOffered"
                                            type="button"
                                            data-composer-mic
                                            class="composer-ghost h-8 w-8 shrink-0 max-md:h-11 max-md:w-10"
                                            :class="{ 'composer-active': voiceOn, 'composer-yields': staged && !voiceOn }"
                                            :disabled="voice.unsupported !== undefined || (!reachable && !voiceOn)"
                                            @click="toggleVoice"
                                            @pointerenter="voice.warm()"
                                            @focus="voice.warm()"
                                            v-tooltip.top="voiceHint"
                                            :aria-pressed="voiceOn"
                                            :aria-label="t(`chat.chatPane.talkHandsFree`)"
                                        >
                                            <Icon
                                                name="microphone"
                                                class="text-xs transition-transform max-md:text-base"
                                                :style="
                                                    voiceState === 'listening'
                                                        ? { transform: `scale(${1 + Math.min(0.5, voiceLevel * 3)})` }
                                                        : undefined
                                                "
                                            />
                                        </button>

                                        <ComposerSendButtons
                                            v-model:later-open="laterOpen"
                                            :stop-shown="turnStoppable && !ending"
                                            :stop-hint="stopHint"
                                            :stop-label="stopLabel"
                                            :send-shown="sendShown"
                                            :send-disabled="!canSend"
                                            :held="held"
                                            :send-hint="sendHint"
                                            :caret-shown="caretShown"
                                            :hold-caret="holdSendCaret"
                                            :anyway="anyway"
                                            :mic-shares="micShares"
                                            :flash-later="flashed === 'later'"
                                            :scheduled-label="scheduledLabel"
                                            :scheduled-kind="scheduledKind"
                                            :scheduled-when="scheduledWhen"
                                            :scheduled-icon="scheduledIcon"
                                            :retimes="retimes"
                                            :continue-name="continueName"
                                            :replies="replies"
                                            :staged="staged"
                                            :starts="starts"
                                            @stop="paneView.stop()"
                                        />
                                    </div>
                                </div>
                            </form>

                            <!-- Held until the next press, typing or ×, with the page that fixes it; keyed on the repeat count so the same
                             failure again re-announces (role=alert) and shakes instead of looking like a press that didn't take. -->
                            <Notice
                                v-if="voiceFailure"
                                :key="voiceFailure.repeats"
                                :tone="voiceFailure.tone"
                                icon="microphone"
                                size="sm"
                                :class="{ 'ui-shake': voiceFailure.repeats > 0 }"
                                :dismiss-label="t(`ui.action.dismiss`)"
                                data-voice-failure
                                @dismiss="voice.dismiss()"
                            >
                                {{ voiceFailure.message }}
                                <template v-if="voiceFailure.action" #actions>
                                    <Button
                                        v-if="voiceFailure.action.to"
                                        :as="RouterLink"
                                        :to="voiceFailure.action.to"
                                        size="small"
                                        thumb
                                        tier="accent"
                                    >
                                        {{ voiceFailure.action.label }}
                                    </Button>
                                    <Button v-else size="small" thumb tier="accent" @click="voiceFailure.action.run?.()">
                                        {{ voiceFailure.action.label }}
                                    </Button>
                                </template>
                            </Notice>
                            <!-- The speech model on its way while the mic is already listening: how far, how long, and that nothing said is lost. -->
                            <div v-else-if="voiceSetup" class="flex items-center gap-2 px-1 text-2xs text-muted" data-voice-setup aria-live="polite">
                                <Icon name="microphone" class="shrink-0 text-2xs text-link" />
                                <Meter
                                    :value="voiceSetup.fraction"
                                    class="w-16 shrink-0"
                                    :label="t(`chat.composerVoice.setupLabel`)"
                                    :valuetext="voiceSetup.valuetext"
                                />
                                <span class="min-w-0 truncate">{{ voiceSetup.line }}</span>
                            </div>
                            <!-- A press the sandbox has to be there for, waiting for it, its words still in the box (heldPress.ts). -->
                            <div v-if="held" class="flex items-center gap-2 px-1 text-2xs text-subtle" role="status" data-testid="chat-held-press">
                                <Icon name="clock" class="text-2xs" />
                                <span>{{ t(`chat.chatPane.goesWhenAnswers`) }}</span>
                                <button type="button" class="touch-target cursor-pointer hover:text-content hover:underline" @click="dropHeld()">
                                    {{ t(`chat.chatMessageView.cancelSend`) }}
                                </button>
                            </div>
                            <p v-else-if="workflowFailure" class="px-1 text-2xs text-danger">{{ workflowFailure }}</p>
                            <p v-else-if="loopFailure" class="px-1 text-2xs text-danger">{{ loopFailure }}</p>
                            <!-- Role capability text appears where the message is written. -->
                            <p v-else-if="roleNotice" class="flex items-center gap-1.5 px-1 text-2xs text-warning">
                                <Icon name="exclamation-circle" class="shrink-0 text-2xs" />{{ roleNotice }}
                            </p>
                        </template>
                    </template>
                    <slot name="foot" :block="subagentOf || readOnly ? undefined : statusBlock" />
                </div>
                <div v-if="inRoom" class="home-room-floor" aria-hidden="true"></div>
            </div>
        </div>

        <!-- "Should have been masked" beside a value selected in one message: the press floats over the transcript, mounted once per pane. -->
        <LeakSelectionReport v-if="!withheldTurns" :root="scroller" :conversation-id="conversation.conversationId" />

        <!-- The pane's status bar, outside the scroller: about the pane (context, subscription, daemon liveness), not the message. Withheld
             from the strip; its hints and refusals say nothing where the subagent bar or the read-only line stands in the composer's place. -->
        <ChatPaneStatus v-if="connected && !withheldTurns" :block="subagentOf || readOnly ? undefined : statusBlock" :hint="subagentOf || readOnly ? `` : composerHint" />

        <!-- The composer's menus, each in the app's standard desktop-panel/mobile-sheet swap (ResponsiveOverlay), uncapped in height.
             A called-back note grows the footer; it does not move the model picker's anchor away from the pill that opened it. -->
        <ResponsiveOverlay v-if="!isGuest" v-model="modelOpen" :anchor="modelPill?.el ?? settingsAnchor" :header="t(`shared.model`)" beside="[data-account-pick]" panel-class="w-[26rem]">
            <ChatModelPicker :conversation="conversation" :opens-at="modelAt" @selected="modelOpen = false" />
        </ResponsiveOverlay>
        <ResponsiveOverlay v-model="modeOpen" :anchor="modePill ?? settingsAnchor" cross="end" :header="plainWords ? t(`chat.composerMore.plain.mode`) : t(`chat.words.agentMode`)" panel-class="w-56 p-1">
            <ChatModeMenu @selected="modeOpen = false" />
        </ResponsiveOverlay>
        <ResponsiveOverlay v-model="roleOpen" :anchor="settingsAnchor" cross="end" :header="t(`chat.words.acts`)" panel-class="w-80 p-1">
            <ChatRoleMenu :picked="conversation.selection.actsAs.value" @picked="pickRole($event)" />
        </ResponsiveOverlay>
        <ResponsiveOverlay v-model="placementOpen" :anchor="settingsAnchor" cross="end" :header="t(`chat.words.whereRuns`)" panel-class="w-80 p-1">
            <ChatPlacementMenu :conversation="conversation" @selected="placementOpen = false" />
        </ResponsiveOverlay>
        <ComposerStartMenu :start="startFrom" :conversation="conversation" :anchor="settingsAnchor" />
        <ResponsiveOverlay
            v-model="runThroughOpen"
            :anchor="settingsAnchor"
            cross="end"
            :header="t(`chat.chatPane.runMessageThrough`)"
            panel-class="w-80 p-1"
        >
            <ChatRunThroughMenu
                :loop="conversation.loopId.value"
                :workflow="conversation.workflowId.value"
                @loop="pickLoop($event)"
                @workflow="pickWorkflow($event)"
                @manage="manageRunThrough()"
            />
        </ResponsiveOverlay>
        <!-- The send's caret: when else it goes. Around a spent allowance, first the ways that make room and send at once; then
             a reset, an hour, a day or another agent's land, each of which sends it booked for then (ComposerSendLater). -->
        <HeldTurnTimePanel v-if="setsHeldTurn" v-model="laterOpen" :anchor="sendCaret" />
        <ResponsiveOverlay v-else v-model="laterOpen" @update:model-value="!$event && laterPanel?.keepSheetPick()" :anchor="sendCaret" cross="end" :header="t(`chat.sendLater.title`)" panel-class="w-80 p-1">
            <ComposerSendSooner
                v-if="hasWays"
                :can-send="canSend"
                :sends-now="sendsNow"
                :fallback-name="fallbackName"
                :can-reset="resetOffered"
                :resetting="resetting"
                :note="waysNote"
                @now="sendNow()"
                @fallback="sendOnFallback()"
                @reset="resetAndSend()"
            />
            <ComposerSendLater ref="laterPanel"
                v-if="laterShown"
                :conversation="conversation"
                :picked="conversation.sendLater.value"
                :custom="laterCustom"
                @pick="sendAt($event)"
            />
        </ResponsiveOverlay>
        <!-- The settings themselves; their rows hand off to the panels above. -->
        <ResponsiveOverlay v-model="moreOpen" :anchor="settings?.el" cross="end" :header="t(`chat.chatPane.message`)" panel-class="w-80 p-1">
            <ComposerMoreMenu :set="setControls" :rows="moreRows" :steered="steered" @pick="openFromMore($event)" @press="pressSet($event)" @clear="clearSet($event)" />
        </ResponsiveOverlay>
    </div>
</template>
