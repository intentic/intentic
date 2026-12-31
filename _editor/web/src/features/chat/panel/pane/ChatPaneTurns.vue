<script setup lang="ts">
import { Button, EmptyState, Icon, ui, vSkeletonSource } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, defineAsyncComponent, inject, provide, ref, watch } from "vue";
import { loadChunk } from "@intentic/ui/chunk";
import { awaitingUser, turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { CHAT_SURFACE, useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { useToolCalls } from "../../../../models/conversations/tools/useToolCalls";
import ChatForkCut from "../../transcript/ChatForkCut.vue";
import ChatForkLine from "../../transcript/ChatForkLine.vue";
import ChatFreshLine from "../../transcript/ChatFreshLine.vue";
import ChatMessageView from "../../transcript/ChatMessageView.vue";
import ChatJobRow from "../../transcript/ChatJobRow.vue";
import { jobOfRow, newsOnRow } from "../../transcript/jobPhase";
import ChatStepGroup from "../../transcript/steps/ChatStepGroup.vue";
import { useStepGroups } from "../../transcript/steps/useStepGroups";
import ChatTopicLine from "../../transcript/ChatTopicLine.vue";
import ChatTranscriptSkeleton from "../../transcript/ChatTranscriptSkeleton.vue";
import { QUIET_TRANSCRIPT_WAIT } from "../../../../models/conversations/transcript/transcriptWait";
import ChatTurnStatus from "../../transcript/ChatTurnStatus.vue";
import LiveStepPeek from "../../transcript/liveStep/LiveStepPeek.vue";
import { provideLiveStepPeek } from "../../transcript/liveStep/useLiveStepPeek";
import NoticeReceipt from "../../transcript/notices/NoticeReceipt.vue";
import { useNoticeWait } from "../../transcript/notices/noticeWait";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { useAudience } from "../../../../app/useAudience";
import { useTier } from "../../../../client/sandbox/useTier";
import ChatSystemPrompt from "../../transcript/prompt/ChatSystemPrompt.vue";
import ChatShotViewer from "../../transcript/shots/ChatShotViewer.vue";
import ChatTurnShots from "../../transcript/shots/ChatTurnShots.vue";
import ChatTurnDeliverables from "../../transcript/deliverables/ChatTurnDeliverables.vue";
import ChatTurnNotes from "../../transcript/deliverables/ChatTurnNotes.vue";
import ChatFoot from "../../transcript/held/ChatFoot.vue";
import { isQueuedHold } from "../../transcript/held/heldQueue";
import { useShotViewer } from "../../transcript/shots/useShotViewer";
import {
    type ChatMessage,
    type ChatTurn,
    foldsIntoTurn,
    fromSandbox,
    openedBeforeToday,
} from "../../../../models/conversations/transcript/transcript";
import { NO_EVENTS } from "../../../../models/conversations/transcript/noticeLayout";
import { errandOf } from "../../../../models/conversations/run/errands";
import { useBarLine } from "../line/barLine";
import { tellTimes } from "../../transcript/tellTimes";
import { usePaneTranscript } from "./paneTranscript";
import { TRANSCRIPT_PARKED, useRowBudget, windowTurns } from "./paneWindow";
import { viewingIn } from "./paneSurface";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import FileRefPeek from "../../../../parts/workspace/FileRefPeek.vue";
import { retryHydrate } from "../../../../models/conversations/run/useChat-sessions";
import { useBusySince, useElapsedWords } from "../../../../components/progress/useProgress";
import { CARD_ANSWERS_WITHHELD } from "../../../../components/ChatCard.vue";
import { useDriveRefusal } from "../../session/driveRefusal";
import ChatSealHead from "../seal/ChatSealHead.vue";

// A pane's turns: rows grouped by prompt, the marks between them, each turn's pictures and the one viewer walking them.

const t = useT();

const props = defineProps<{
    // A subagent's own record (ChatSubagentPane), not a conversation: nothing was prompted into it that has a record of
    // its own to disclose, and nothing in it can be forked from.
    subagent?: boolean;
    // The card over the box says the held turn's own time (ChatFoot).
    appointed?: boolean;
}>();

const { conversation, messages, streaming, ending, awaitingDecision, foot } = usePaneView();
// A reader who follows this chat without driving it reads every card the agent parks on, and is told who answers it
// instead of being handed answers the daemon would refuse (ChatCard).
const driveRefusal = useDriveRefusal(() => conversation.value.conversationId);
provide(
    CARD_ANSWERS_WITHHELD,
    computed(() => (driveRefusal.value === undefined ? undefined : t(`chat.cardReplies.waitsOnDriver`))),
);
const { showToolCalls } = useToolCalls();
const { isGuest } = useTier();
// Whether a notice's wait still runs: it stays in the column while it does, and moves to its turn's receipt after.
const waitOf = useNoticeWait();
const { agentById } = useAgents();
// How the last read of this chat went, when it has not answered yet (TranscriptView.refresh).
const refresh = computed(() => conversation.value.transcript.refresh.value);
// Something already waits in this chat (a first message booked for later, one held for memory, one on its way): drawn at its
// foot, so the empty invitation to start a conversation would sit right on top of the message that started it. A message
// being taken back counts until the sandbox has let it go.
const queued = computed(() => foot.value.length > 0 || (conversation.value.turn.inFlight.queue.value?.items.length ?? 0) > 0);
const {
    turns,
    turnShots,
    repeatedChecklists,
    incidents,
    notices,
    runsNow,
    isStreaming,
    liveRow,
    showTurnStatus,
    stripOf,
    deliverablesOf,
    markdownOf,
    writingIn,
    checklistViews,
    topics,
    dayMarks,
    forkCuts,
    cutsAbove,
    skeleton,
    waiting,
    staleness,
} = usePaneTranscript({
    messages,
    writing: computed(() => conversation.value.transcript.writing.value),
    streaming,
    ending,
    awaitingDecision,
    showToolCalls,
    loading: computed(() => conversation.value.transcript.loading.value),
    conversationId: computed(() => conversation.value.conversationId),
    rowsOwed: computed(() => {
        const card = agentById(conversation.value.conversationId);
        return card !== undefined && (turnInFlight(card) || awaitingUser(card));
    }),
    refresh,
    fileDrafts: computed(() => conversation.value.turn.fileDrafts.value),
    pending: (row) => waitOf(row) !== undefined,
});
// How long the reconnect has been going, beside the line that says so once it outlasts a blip (useElapsedWords).
const reconnectingFor = useElapsedWords(useBusySince(() => staleness.value?.kind === `reconnecting`));
// The rows drawn, newest first (paneWindow.ts): a long chat opens on its last rows, mounts more at idle up to a window,
// and draws the rest above as the reader climbs to the mark (`edge`) over the oldest row drawn.
const edge = ref<HTMLElement>();
const budget = useRowBudget({
    messages,
    conversationId: computed(() => conversation.value.conversationId),
    // A host that owns no stick-to-bottom scroller never says the reader is at the newest, so nothing drawn is taken down.
    parked: inject(TRANSCRIPT_PARKED, ref(false)),
    edge,
});
const shownTurns = computed(() => windowTurns(turns.value, messages.value.length, budget.value, conversation.value.transcript.historyPrompt.value));
// The rows a turn draws. Those an incident folds away (chatIncidents.ts), and the notices its receipt or a fleet's card
// holds (noticeLayout.ts), leave no wrapper behind, so the rows on either side still close up, unless a fork mark hangs
// above one.
const drawnRows = (turn: ChatTurn): readonly ChatMessage[] => {
    const folded = incidents.value.folded;
    const held = notices.value.folded;
    return folded.size === 0 && held.size === 0
        ? turn.messages
        : turn.messages.filter((message) => (!folded.has(message.id) && !held.has(message.id)) || cutsAbove.value.get(message.id) !== undefined);
};
// A home's lands are committed too, which its receipt says.
const home = computed(() => isHomeConversationId(conversation.value.conversationId));
// Every row is drawn: only then is the column's top the conversation's (the paging press, the fork line, the prompt).
const whole = computed(() => budget.value >= messages.value.length);
// The top of the conversation is on screen, so the figure that says what it was told before its first word is drawn.
// That context (system prompt, injected notes) is agent plumbing: plain-words readers don't get it, and their first
// message then draws its own paperclip, since `opening` follows this.
const { maker } = useAudience();
const showsPrompt = computed(() => !maker.value && !conversation.value.transcript.historyMore.value && whole.value && messages.value.length > 0 && !props.subagent);
// The first message sent here, by the reader or another sandbox: the Context glyph beside it reads out everything said before
// their first word (ChatSystemPrompt), the context that message went out with included, so it draws no paperclip of its own.
const opening = computed(() => (showsPrompt.value ? messages.value.find((message) => message.role === `user` || fromSandbox(message)) : undefined));
// Its first row is the reader's own message, in its bubble: where the panel's bar shares its line with the turns, a chat
// begins on that line (line/barLine.css). Read off the rows, so a gate or a fork's own line above them is CSS's to see.
const top = computed(() => (whole.value && !conversation.value.transcript.historyMore.value ? messages.value[0] : undefined));
const speaksFirst = computed(() => top.value?.role === `user` && errandOf(top.value) === undefined && !foldsIntoTurn(top.value));
// The day the conversation began stands in the bar while the bar lies over the turns (ChatTabs), and nowhere when that
// is today; every other surface draws it over the first message. The days after it are drawn where they begin.
const line = useBarLine();
const dayOf = (turn: ChatTurn): string | undefined =>
    top.value !== undefined && turn.id === turns.value[0]?.id && (line?.place.value !== undefined || openedBeforeToday(messages.value) === undefined)
        ? undefined
        : dayMarks.value.get(turn.id);
// The Context glyph stands beside the first message; one with no bubble to stand beside (another sandbox's task) leaves it here.
const promptOnDay = (index: number): boolean =>
    index === 0 && showsPrompt.value && !(opening.value !== undefined && opening.value.role === `user` && errandOf(opening.value) === undefined);
const doomed = computed(() => conversation.value.transcript.doomed.value);
const backgroundJobs = computed(() => agentById(conversation.value.conversationId)?.jobs);
// The rows that mark a new topic, each drawn as a line over the turn it opens (ChatTopicLine).
const topicMarks = computed(() => new Set([...topics.value.marks.values()].map((mark) => mark.id)));
// A row not drawn where it stands: folded into the incident drawn after it, onto its turn's receipt or a fleet's card, a
// checklist repeating the one above, a topic's mark, or a hold whose message has its own line at the foot (ChatFoot).
const unseen = (message: ChatMessage): boolean =>
    topicMarks.value.has(message.id) ||
    incidents.value.folded.has(message.id) ||
    notices.value.folded.has(message.id) ||
    isQueuedHold(message) ||
    (repeatedChecklists.value.has(message.id) && !isStreaming(message));
// Rows that each fold to a band, run together, stand as one band (stepGroups.ts); a row not drawn between two of them
// does not keep them apart.
const steps = useStepGroups({
    turns,
    cuts: cutsAbove,
    doomed,
    live: liveRow,
    unseen,
    jobs: backgroundJobs,
    showToolCalls,
    conversationId: computed(() => conversation.value.conversationId),
});
const stepGroups = steps.groups;
const telling = tellTimes();
// This window's own error line: what the transcript cannot say (a send the sandbox refused, a stream that broke, where to
// install an engine). A turn's failure is never on it: the daemon's notice row is the one place that says one
// (turnFailures.ts), so the two can no longer say the same failure twice, or say it raw.
const error = computed(() => {
    const said = conversation.value.error.value;
    return said === null || said.trim() === `` ? undefined : said;
});
const viewer = useShotViewer(
    turns,
    turnShots,
    computed(() => conversation.value.scope.value),
);
provide(CHAT_SURFACE, viewingIn(useChatSurface(), viewer));
// Pages the live turn is still writing (turnFacts' page_draft), loaded the first time a turn writes one.
const ChatPageDrafts = defineAsyncComponent(() => loadChunk(() => import(`../../transcript/pages/ChatPageDrafts.vue`)));
const drafting = computed(() => streaming.value && conversation.value.turn.pageDrafts.value.size > 0);

// The live turn's status line stands at the foot of the newest turn, on that turn's receipt (NoticeReceipt), so the line
// that says it is working is the line that then says how it went. A turn called back before it was sent left the
// transcript whole, and is told over the box (ChatUnsentNote).
const working = computed(() => showTurnStatus.value && conversation.value.turn.back.calledBack.value === undefined);
const newest = computed(() => turns.value.at(-1)?.id);
const statusOn = (turn: ChatTurn): boolean => working.value && turn.id === newest.value;

// The card the status line raises on its step, whichever turn that line stands under.
const livePeek = provideLiveStepPeek(() => conversation.value.conversationId);

// The column whose `path:line` links raise a preview of the file (FileRefPeek).
const column = ref<HTMLElement>();
watch(
    column,
    (element, _previous, onCleanup) => {
        if (element !== undefined && line !== undefined) {
            onCleanup(line.seat(element));
        }
    },
    { flush: `post` },
);
// What this conversation's next wait draws (ChatTranscriptSkeleton): its turns as they last stood, kept per conversation.
// A host that asks for a quiet wait draws none, so nothing is taken for it either.
const quiet = inject(QUIET_TRANSCRIPT_WAIT, false);
const imprint = computed(() => (quiet ? undefined : `chat.transcript:${conversation.value.conversationId}`));
</script>

<template>
    <div ref="column" class="chat-turns flex flex-1 flex-col pt-4" v-on="telling">
        <!-- One preview for every file link in the column, hanging off whichever link the pointer or focus is on. -->
        <FileRefPeek :host="column" />
        <LiveStepPeek :peek="livePeek" />
        <!-- A private conversation's head: who reads it (the pill a reader changes it from), and every time it was opened without asking (ChatSealHead). -->
        <ChatSealHead v-if="!props.subagent" />
        <!-- The rest of the conversation, above the window it opened on (a long chat starts mid-history); drawn only where more exists. -->
        <div v-if="conversation.transcript.historyMore.value && whole" class="flex justify-center py-2">
            <!-- The press is the words, not the row — a full-width button would light up on any pointer crossing the top with no visible edges. -->
            <button
                type="button"
                :class="ui.textButton({ tone: `subtle`, size: `xs`, flush: true })"
                :disabled="conversation.transcript.loadingOlder.value"
                @click="conversation.transcript.loadOlder()"
            >
                {{ conversation.transcript.loadingOlder.value ? t(`chat.chatPane.loadingEarlierTurns`) : t(`chat.chatPane.loadEarlierTurns`) }}
            </button>
        </div>
        <!-- Where a forked chat says so, above its inherited turns; held back until the reader reaches that point. -->
        <ChatForkLine v-if="!conversation.transcript.historyMore.value && whole && !props.subagent" />
        <ChatFreshLine v-if="!conversation.transcript.historyMore.value && whole && !props.subagent" />
        <!-- Rows above the window are not drawn: this mark, within a screen of the top, draws the next slice of them. -->
        <div v-if="messages.length > 0 && !whole" ref="edge" class="h-px shrink-0" aria-hidden="true"></div>
        <!-- The turns as one element, so the skeleton has one thing to remember them by; stacked by the column's own gap. -->
        <div v-if="messages.length > 0" v-skeleton-source.end="imprint" class="chat-stack flex flex-col" :class="speaksFirst && `chat-line-opens`">
            <!-- One section per turn, so each prompt's sticky range ends where its own answer does. -->
            <!-- `index` is for the day marker below, the one row that cares about its column position, not its turn. -->
            <template v-for="(turn, index) in shownTurns" :key="turn.id">
                <!-- Over the first message of a new topic, and of nothing else: what is above it fades (`chat-past`). -->
                <ChatTopicLine
                    v-if="topics.marks.has(turn.id)"
                    :class="{ 'chat-past': topics.past.has(turn.id) }"
                    :conversation-id="conversation.conversationId"
                    :mark="topics.marks.get(turn.id)!"
                    :past="topics.past.has(turn.id)"
                />
                <!-- The day this stretch was sent, drawn only where the date changes (dayMarks), between sections rather than inside one (a boundary, not part of a turn). -->
                <!-- The first is not drawn when it is today, or when the bar says it (`dayOf`). The Context glyph stands here only
                     for a first message with no bubble of its own, and only at the real top (`showsPrompt`), since mid-history it
                     would claim a beginning that isn't on screen. -->
                <div
                    v-if="dayOf(turn) || promptOnDay(index)"
                    class="flex items-center justify-center gap-1.5 pb-0.5 text-2xs text-subtle"
                    :class="{ 'pt-3': index > 0, 'chat-past': topics.past.has(turn.id) }"
                >
                    <span v-if="dayOf(turn)">{{ dayOf(turn) }}</span>
                    <ChatSystemPrompt v-if="promptOnDay(index)" :conversation-id="conversation.conversationId" :notes="opening?.notes" />
                </div>
                <!-- `chat-pin-host` carries `--chat-pin`: this turn's prompt writes its pinned height there, and anything sticky inside the turn reads it. -->
                <!-- `chat-turn` scopes the fork marks' hover (chat.css): each lights for the rows above it, not for the whole turn. -->
                <section class="chat-pin-host chat-stack chat-turn relative flex flex-col" :class="{ 'chat-past': topics.past.has(turn.id) }">
                    <!-- v-memo keys rendered inputs so streaming updates only the active row. -->
                    <!-- `doomed` is part of the memo key because struck rows render differently. -->
                    <!-- The checklist view is a fresh object per rebuild, so only the few rows that carry a
                         checklist redraw each tick; every other row keys on a stable `undefined`. -->

                    <!-- A display-contents wrapper keeps message children in the section's flex flow. -->
                    <div
                        v-for="message in drawnRows(turn)"
                        :key="message.id"
                        v-memo="[
                            message,
                            isStreaming(message),
                            turn.folded,
                            doomed.has(message.id),
                            cutsAbove.get(message.id),
                            repeatedChecklists.has(message.id),
                            incidents.drawn.get(message.id),
                            incidents.folded.has(message.id),
                            notices.tiers.get(message.id),
                            notices.groups.get(message.id),
                            notices.folded.has(message.id),
                            topicMarks.has(message.id),
                            checklistViews.get(message.id),
                            opening?.id === message.id,
                            stepGroups.heads.get(message.id),
                            stepGroups.folded.has(message.id),
                            stepGroups.heads.has(message.id) ? backgroundJobs : undefined,
                            steps.headState(message.id),
                            steps.tailSteps(message.id),
                            steps.timeState(message.id),
                        ]"
                        class="chat-row contents"
                        :class="cutsAbove.get(message.id) !== undefined && !props.subagent && `chat-cut-row`"
                    >
                        <!-- Fork marks sit between message rows because row overflow clips marks above a row. -->
                        <ChatForkCut v-if="cutsAbove.get(message.id) !== undefined && !props.subagent" :cut="cutsAbove.get(message.id)!" />
                        <ChatStepGroup
                            v-if="stepGroups.heads.has(message.id)"
                            :group="stepGroups.heads.get(message.id)!"
                            :live="backgroundJobs"
                            :folds="steps.folds(stepGroups.heads.get(message.id)!)"
                            :open="steps.isOpen(stepGroups.heads.get(message.id)!)"
                            :time="steps.time(message.id)"
                            :class="{ 'chat-doomed': doomed.has(message.id) }"
                            @update:open="steps.setOpen(stepGroups.heads.get(message.id)!, $event)"
                        >
                            <template #default="{ inspect }">
                                <template v-for="member in stepGroups.heads.get(message.id)!.members" :key="member.id">
                                    <ChatJobRow
                                        v-if="jobOfRow(member)"
                                        :job="jobOfRow(member)!"
                                        :news="newsOnRow(member, notices.groups.get(member.id)?.rows)"
                                        unfolded
                                        @inspect="inspect"
                                    />
                                    <ChatMessageView
                                        v-else
                                        :message="member"
                                        :streaming="false"
                                        :doomed="doomed.has(member.id)"
                                        :steps="steps.memberSteps(stepGroups.heads.get(message.id)!)"
                                    />
                                </template>
                            </template>
                        </ChatStepGroup>
                        <!-- A row drawn inside a step group above, or not drawn where it stands (unseen), is not drawn here. -->
                        <ChatMessageView
                            v-else-if="!stepGroups.folded.has(message.id) && !unseen(message)"
                            :message="message"
                            :incident="incidents.drawn.get(message.id)"
                            :notice-tier="notices.tiers.get(message.id)"
                            :arrivals="notices.groups.get(message.id)?.rows"
                            :streaming="isStreaming(message)"
                            :folded="message.id === turn.id ? turn.folded : undefined"
                            :doomed="doomed.has(message.id)"
                            :checklist-view="checklistViews.get(message.id)"
                            :opening="opening?.id === message.id"
                            :steps="steps.tailSteps(message.id)"
                            :band="steps.time(message.id)"
                        />
                    </div>
                    <!-- Pages the live turn is still writing, drawn as their markup streams in, just above where the turn says it is working. -->
                    <ChatPageDrafts v-if="drafting && turn.id === newest" />
                    <!-- What the turn is doing, then how it went, and what happened to its machinery behind the count (NoticeReceipt). -->
                    <NoticeReceipt
                        v-if="statusOn(turn) || notices.receipts.get(turn.id)"
                        :receipt="notices.receipts.get(turn.id) ?? NO_EVENTS"
                        :live="runsNow(turn)"
                        :working="statusOn(turn)"
                        :incidents="incidents.drawn"
                        :home="home"
                    />
                    <!-- The documents the turn made or changed, for a person to open (ChatTurnDeliverables). -->
                    <ChatTurnDeliverables
                        v-if="deliverablesOf(turn)"
                        :deliverables="deliverablesOf(turn)!"
                        :writing="writingIn(turn)"
                        :agent="conversation.scope.value"
                    />
                    <!-- What it wrote down for later turns to read, with the way to take it back (ChatTurnNotes). -->
                    <ChatTurnNotes v-if="!isGuest && markdownOf(turn)" :paths="markdownOf(turn)!" />
                    <!-- The pictures the turn's tools showed the agent, where its answer is read (ChatTurnShots). -->
                    <ChatTurnShots
                        v-if="stripOf(turn)"
                        :shots="stripOf(turn)!"
                        :agent="conversation.scope.value"
                        :revealed="viewer.revealed.value.has(turn.id)"
                        @view="viewer.view"
                        @reveal="viewer.reveal(turn.id, $event)"
                    />
                    <!-- The fork point sits after the answer and inside its hover region. -->
                    <ChatForkCut v-if="!props.subagent" class="chat-cut-row" :cut="forkCuts.get(turn.id) ?? messages.length" />
                </section>
            </template>
        </div>
        <!-- The transcript is on its way (a history open, an empty local mirror); without this it briefly reads as data loss, not loading. -->
        <ChatTranscriptSkeleton v-else-if="skeleton" :of="imprint" @retry="retryHydrate(conversation)" />
        <!-- A read that did not answer, with nothing painted to fall back on: said, with the press that asks again, never the empty invitation to start a conversation. -->
        <EmptyState
            v-else-if="refresh?.kind === `failed`"
            :title="t(`chat.chatPaneTurns.couldntOpen`)"
            :line="refresh.reason ?? ``"
            role="alert"
            class="flex-1 px-4"
        >
            <template #actions>
                <Button size="small" thumb tier="accent" @click="retryHydrate(conversation)">{{ t(`chat.chatTranscriptSkeleton.retry`) }}</Button>
            </template>
        </EmptyState>
        <!-- What an empty chat says, which is the composer's to word; not while it loads, whose outline is only held back a moment. -->
        <slot v-else-if="!waiting && !queued" name="empty" />
        <!-- A run followed before any of its rows are here has no turn to stand on, so its status line stands alone. -->
        <div v-if="working && messages.length === 0" class="chat-meta"><ChatTurnStatus /></div>
        <!-- What waits or is on its way, where the message the reader just sent would have been: after everything that ran, above the error line a press on it may leave. -->
        <ChatFoot :appointed="appointed" />
        <p v-if="error !== undefined" class="min-w-0 text-xs text-danger">{{ error }}</p>
        <!-- A read of a painted chat that has not answered: what is shown is the saved copy, said quietly, not as the error line. A live stream is fresher than either. -->
        <p v-if="staleness" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-subtle" role="status">
            <template v-if="staleness.kind === `reconnecting`">
                <Icon name="spinner" spin class="text-2xs" />
                <span>{{ t(`chat.chatPaneTurns.reconnecting`) }}</span>
                <span v-if="reconnectingFor" class="tabular-nums">{{ reconnectingFor }}</span>
            </template>
            <template v-else>
                <Icon name="exclamation-triangle" class="text-2xs text-warning" />
                <span>{{ t(`chat.chatPaneTurns.couldntRefresh`) }}</span>
                <span v-if="staleness.reason">{{ staleness.reason }}</span>
                <Button size="small" thumb tier="accent" @click="retryHydrate(conversation)">{{ t(`ui.action.retry`) }}</Button>
            </template>
        </p>
        <!-- Mounted only while open, so a chat nobody is looking through pictures in computes none of its filmstrip. -->
        <ChatShotViewer
            v-if="viewer.open.value"
            v-model:open="viewer.open.value"
            :shots="viewer.shots.value"
            :start="viewer.start.value"
            :agent="conversation.scope.value"
            :prompts="viewer.prompts.value"
        />
    </div>
</template>
