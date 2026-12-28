<script setup lang="ts">
import { MarkdownParts, ui, useDevice } from "@intentic/ui";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { copyCodeFromEvent } from "@intentic/ui/markdown";
import { basename } from "@intentic/ui/path";
import { REQUEST_FIELDS } from "@intentic/sandbox-contract/events/transcript";
import { computed, defineAsyncComponent, nextTick, reactive, ref, useTemplateRef, watch } from "vue";
import { loadChunk } from "@intentic/ui/chunk";
import { attachmentPreview } from "../drafts/attachmentPreviews";
import { errandLine, errandOf } from "../../../models/conversations/run/errands";
import { allowedAsStep, changedNothing, type ChatMessage, type ChecklistView, continuationKind, foldsIntoTurn } from "../../../models/conversations/transcript/transcript";
import { pinPrompt } from "./promptPins";
import { pressProse } from "./prosePress";
import { watchClamp } from "./clampWatch";
import { type CardAnswer, requestIdOf } from "../../../models/conversations/session/cardReplies";
import { useMarkdown } from "../../../lib/markdown/useMarkdown";
import { prosePicture } from "../../../models/workspace/home/thumbnails";
import { useShieldedMarks } from "../panel/privacy/useShieldedWords";
import { claimInText, openClaimed } from "../../../workbench/side/sideLinks";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useAudience } from "../../../app/useAudience";
import ChatAttachmentStrip from "../composer/ChatAttachmentStrip.vue";
import ChatReadAloud from "../voice/ChatReadAloud.vue";
import ChatPinnedAttachments from "./attachments/ChatPinnedAttachments.vue";
import ChatViewingChip from "./attachments/ChatViewingChip.vue";
import ChatSystemPrompt from "./prompt/ChatSystemPrompt.vue";
import NeedCard from "../../needs/NeedCard.vue";
import { CARDS } from "./cards/cardComponents";
import ChatAskStub from "../panel/asks/ChatAskStub.vue";
import { useAskDock } from "../panel/asks/askDock";
import ChatJobRow from "./ChatJobRow.vue";
import ChatUnsentLine from "./ChatUnsentLine.vue";
import ChatAsideLane from "./asides/ChatAsideLane.vue";
import ChatNotes from "./asides/ChatNotes.vue";
import ChatTodoList from "./ChatTodoList.vue";
import ChatTurnAsides from "./asides/ChatTurnAsides.vue";
import ChatTurnStatus from "./ChatTurnStatus.vue";
import { isFreshStart } from "./notices/noticeLook";
import NoticeFreshStart from "./notices/NoticeFreshStart.vue";
import NoticeMemory from "./notices/NoticeMemory.vue";
import NoticeArrival from "./notices/NoticeArrival.vue";
import NoticeNews from "./notices/NoticeNews.vue";
import NoticeStrip from "./notices/NoticeStrip.vue";
import NoticeRow from "./notices/NoticeRow.vue";
import { isArrival, isNews, type NoticeTier } from "../../../models/conversations/transcript/noticeLayout";
import { isMemoryHold } from "./held/heldQueue";
import type { ChatIncident } from "../../../models/conversations/transcript/chatIncidents";
import ChatPromptAuthor from "./ChatPromptAuthor.vue";
import type { MergedSteps } from "./steps/stepGroups";
import { useT } from "@intentic/ui/i18n";

// Renders one transcript entry (user bubble, notice line, or assistant turn stack). Card answers go through the pane's
// conversation (CardReplies); per-message UI state lives here.

const t = useT();

const props = defineProps<{
    message: ChatMessage;
    streaming: boolean;
    // Messages folded into this turn (continue-nudges, errands), set only on the opening message (ChatTurn.folded).
    folded?: readonly ChatMessage[];
    // Row would be discarded by the pending edit (ChatPane's `doomed`); a preview only, not an actual state change.
    doomed?: boolean;
    // How this row's checklist snapshot draws (transcript.ts); absent draws the list in full.
    checklistView?: ChecklistView;
    // Rows follow this live bubble, so the column's foot draws the turn's status line rather than this bubble.
    statusBelow?: boolean;
    // A conversation's first message: the Context glyph beside it opens everything the chat was told before its first word
    // (ChatSystemPrompt), the notes this message went out with included, so it draws no paperclip of its own.
    opening?: boolean;
    // The refusal incident this row stands for, the rows before it folded away (chatIncidents.ts).
    incident?: ChatIncident | undefined;
    // A step group's band stands for this row's own run (steps/stepGroups.ts), and how it is drawn here.
    steps?: MergedSteps | undefined;
    // How a notice row is drawn (noticeLayout.ts); a row drawn outside a pane's layout is a plain line.
    noticeTier?: NoticeTier | undefined;
    // The reports, or news about subagents, that arrived back to back with this one, drawn as one here (noticeLayout.ts ArrivalGroup).
    arrivals?: readonly ChatMessage[] | undefined;
}>();

// A fresh start's divider opens the notes it holds from its own Context glyph (NoticeFreshStart), except for a reader of
// plain words, who is not shown the system prompt that opens with them.
const { maker } = useAudience();
const contextOnDivider = computed(() => isFreshStart(props.message) && !maker.value);

// The notes this message went out with. Beside the reader's own bubble they are a paperclip next to the time it was sent, and
// open under it, where the press was; a row with no bubble has the figure on the spine above it (ChatNotes).
const notes = computed(() => (props.opening || contextOnDivider.value ? undefined : props.message.notes?.length ? props.message.notes : undefined));
const bubbled = computed(() => props.message.role === `user` && errand.value === undefined);
const notesOpen = ref(false);

// A one-line row of the meta lane; an arrival's card, news on the owner's edge and a turn's failure strip are drawn on
// their own, which a run of lines does not close up around.
const metaLine = computed(
    () =>
        props.message.role === `notice` &&
        props.message.need === undefined &&
        props.noticeTier !== `strip` &&
        props.noticeTier !== `arrival` &&
        !(props.noticeTier === undefined && isArrival(props.message)) &&
        props.noticeTier !== `news` &&
        !(props.noticeTier === undefined && isNews(props.message)),
);

// A snapshot that moved nothing is not a checklist event, so it draws no line at all — not an empty one.
const showsTodos = computed(
    () => (props.message.todos?.length ?? 0) > 0 && !(props.checklistView !== undefined && changedNothing(props.checklistView)),
);

const { conversation, awaitingDecision, editing, streaming: conversationStreaming, ending } = usePaneView();

// The card this row holds, if any: every button on it answers through the chat's one reply (CardReplies).
const requestId = computed(() => requestIdOf(props.message));
// Gates a card's other buttons while one answer is in flight; the pressed button already holds itself (kit's Button).
const settling = computed(() => requestId.value !== undefined && conversation.value.requests.isReplying(requestId.value));
const reply = async (answer: CardAnswer): Promise<void> => {
    if (requestId.value !== undefined) {
        await conversation.value.requests.reply(requestId.value, answer);
    }
};

// What a row draws inline (a page, a review's findings): loaded the first time a chat draws one, since most never do.
const ChatInlineBlocks = defineAsyncComponent(() => loadChunk(() => import(`./ChatInlineBlocks.vue`)));

// The card this row holds, by its field (CARDS); a row holds at most one, and none where its step stands for it.
const card = computed(() => (allowedAsStep(props.message) ? undefined : REQUEST_FIELDS.find((field) => props.message[field] !== undefined)));

// The ask this row was made in, by the key the dock above the composer lists it under: a card, or a need it raised.
// While the dock carries that ask's whole card, the row draws a one-line stub in its place (ChatAskStub), so one live
// card is never drawn twice; answered, the row draws the settled card, which is the record.
const dock = useAskDock();
const askKey = computed(() => {
    if (card.value !== undefined && requestId.value !== undefined) {
        return `card:${requestId.value}`;
    }
    return props.message.role === `notice` && props.message.need !== undefined ? `need:${props.message.need.id}` : undefined;
});
const stubbed = computed(() => askKey.value !== undefined && dock?.holds(askKey.value) === true);

const { mobile } = useDevice();

// One renderer per message, held for the component's life; file links resolve in the chat's own checkout.
// The words through a computed: a tool or thinking patch replaces the row object with the same text, and a computed
// that returns an equal string wakes nothing, so the live bubble's tail is not re-parsed for a frame that did not write.
const words = computed(() => props.message.text);
const body = useMarkdown(
    words,
    () => props.streaming,
    () => conversation.value.scope.value,
    prosePicture,
    () => props.message.artifacts,
);
// A finished reply's values its model only ever read as tokens, marked, with a hover saying so (useShieldedWords.ts).
const shielded = useShieldedMarks(body, () => props.message.role === `assistant` && !props.streaming);

// Delegated listener for markdown's copy buttons, file links and links a side view claims (inside v-html); bound to
// press, since a live rerender can destroy the button before click fires.
const onMarkdownClick = (event: MouseEvent): void => pressProse(event, conversation.value.conversationId);

// Status line shows for the whole live turn, not just before the first token, since the model can go quiet
// mid-tool-call. Reads the conversation's streaming flag, not this message's. A turn a person ended shows it too, parked
// or not: that line is where the ending is said.
const showTyping = computed(() => props.streaming && !props.statusBelow && (!awaitingDecision.value || ending.value !== undefined));

// Still being written into: live, and nobody has ended the turn. A Stop takes every spinner in the bubble down at the
// press (a tool still letting go reads unfinished, as it will once settled); whatever the stream's tail still brings is
// drawn all the same.
const live = computed(() => props.streaming && ending.value === undefined);

// Edit pencil shows only for a user prompt with a rewindIndex, never mid-turn (agent/rewind.ts), and never while this
// message's own edit is open. Nor for a person whose assistant somebody else set up, who takes nothing back (`guided`).
const access = useAccess();
const editable = computed(
    () =>
        props.message.role === `user` &&
        access.refusal(`agent.rewind`)?.kind !== `guided` &&
        props.message.rewindIndex !== undefined &&
        !conversationStreaming.value &&
        editing.value?.id !== props.message.id,
);

// Clamp overflow (.chat-prompt-text) depends on wrap width, so it's measured via ResizeObserver, not guessed from text.
const bubble = useTemplateRef<HTMLElement>(`bubble`);
// Kept for each shape the prompt is drawn in, six wrapped lines or one while stuck, so scrolling it to the top and back
// draws at once what it measured last time. One answer for both took the chevron off and put it back a second render
// and layout later, on every pass (2026-12-22).
const cut = reactive<{ wrapped: boolean | undefined; stuck: boolean | undefined }>({ wrapped: undefined, stuck: undefined });
const pinned = ref(false);
const overflowing = computed(() => (pinned.value ? (cut.stuck ?? cut.wrapped) : cut.wrapped) ?? false);
const expanded = ref(false);
// Measured with every other prompt's in one pass (clampWatch.ts), skipped while expanded: the box always fits then, and
// remeasuring would clear the collapse flag.
watch(
    bubble,
    (element, _previous, onCleanup) => {
        if (element === null) {
            cut.wrapped = undefined;
            cut.stuck = undefined;
            return;
        }
        // Filed under the shape on screen, which `pinned` leads by a render.
        const answer = (value: boolean): void => void (cut[element.closest(`.chat-prompt-pinned`) === null ? `wrapped` : `stuck`] = value);
        onCleanup(watchClamp(element, { skip: () => expanded.value, answer }));
    },
    { immediate: true, flush: `post` },
);

// Folded messages never pin, since sticking one would cover the prompt it defers to.
const defers = computed(() => foldsIntoTurn(props.message));

// An errand is a prompt the app sent on the user's behalf (errands.ts): named in one quiet line, since a turn nobody
// typed still has to appear as a turn, with the words it actually sent out on the mark beside it.
const errand = computed(() => errandOf(props.message));
const errandSays = computed(() => (errand.value === undefined ? undefined : errandLine(errand.value, props.message)));

// What an errand is about, when its prompt names something a side view can show (a ci-fix errand's failing run): one
// press on its line opens it beside the chat, so the conversation fixing it and the thing it fixes share a screen.
const errandSubject = computed(() => (errand.value === undefined ? undefined : claimInText(props.message.text)));
// A prompt as the reader sees it: the app's own "Continue" (sent in English, the words the agent reads) in the reader's
// language, anything the user typed as typed.
const promptText = (message: ChatMessage): string => {
    const kind = message.role === `user` ? continuationKind(message.text) : undefined;
    if (kind === `plain`) {
        return t(`ui.action.continue`);
    }
    return kind === `afterDenial` ? t(`chat.chatMessageView.continueWithoutDeclined`) : message.text;
};

// Trailer naming the latest thing keeping this turn going, and how many said the same; shown in-flow so it can't shift
// the pinned row's height.
const foldedLabel = (message: ChatMessage): string => errandOf(message)?.label ?? promptText(message).trim();
const trailer = computed(() => {
    const folded = props.folded ?? [];
    const last = folded.at(-1);
    if (last === undefined) {
        return undefined;
    }
    const label = foldedLabel(last);
    return { label, count: folded.filter((message) => foldedLabel(message) === label).length };
});

// Pinned state (.chat-prompt-pinned): whether the prompt is actually stuck, which CSS can't ask. Measured by the
// scroller's one watcher over all its prompts (promptPins.ts), not by one per prompt.
const row = useTemplateRef<HTMLElement>(`row`);

watch(
    row,
    (element, _previous, onCleanup) => {
        pinned.value = false;
        if (element === null || props.message.role !== `user` || defers.value) {
            return;
        }
        // The row's only valid pin anchor is `.chat-scroller`.
        const scroller = element.closest<HTMLElement>(`.chat-scroller`);
        if (scroller === null) {
            return;
        }
        // One prompt pins per turn, so the turn's `--chat-pin` has one writer.
        const host = element.closest<HTMLElement>(`.chat-pin-host`);
        onCleanup(pinPrompt(scroller, { element, host, pinned: (value) => (pinned.value = value) }));
    },
    { immediate: true, flush: `post` },
);

// The character at the middle of a box, as a live one-character range: find-in-page centres its match there.
const middleOf = (element: HTMLElement): Range | undefined => {
    const box = element.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const page = element.ownerDocument;
    const range = page.createRange();
    // WebKit has only the older caretRangeFromPoint.
    if (typeof page.caretPositionFromPoint === `function`) {
        const position = page.caretPositionFromPoint(x, y);
        if (position === null) {
            return undefined;
        }
        range.setStart(position.offsetNode, position.offset);
    } else {
        const caret = page.caretRangeFromPoint(x, y);
        if (caret === null) {
            return undefined;
        }
        range.setStart(caret.startContainer, caret.startOffset);
    }
    // nodeType, not instanceof Text: a popped-out window's nodes belong to its own realm.
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE || !element.contains(node)) {
        return undefined;
    }
    range.setEnd(node, Math.min(range.startOffset + 1, node.textContent?.length ?? 0));
    return range;
};

// A clamped box has no scrollbar, so any scroll event means find-in-page or a screen reader jumped inside it: open it
// and scroll the spot it jumped to back into the middle, since opening re-wraps a stuck prompt's one line.
const onBubbleScroll = (): void => {
    const element = bubble.value;
    if (expanded.value || element === null || (element.scrollTop === 0 && element.scrollLeft === 0)) {
        return;
    }
    const spot = middleOf(element);
    expanded.value = true;
    void nextTick(() => {
        const rect = spot?.getBoundingClientRect();
        if (rect === undefined || rect.height === 0) {
            return;
        }
        element.scrollTop += rect.top + rect.height / 2 - element.getBoundingClientRect().top - element.clientHeight / 2;
    });
};

// Clicking a clamped bubble expands it, one direction only; guarded on an active selection so dragging text doesn't
// trigger it.
const onBubbleClick = (): void => {
    // Reads the bubble's own window's selection, since a popped-out window has its own.
    const selection = bubble.value?.ownerDocument.defaultView?.getSelection() ?? window.getSelection();
    if (expanded.value || !overflowing.value || selection?.isCollapsed === false) {
        return;
    }
    expanded.value = true;
};

const toggleExpanded = (): void => {
    expanded.value = !expanded.value;
    // Reset scroll before the clamp reapplies, or the leftover offset re-triggers onBubbleScroll's find-in-page
    // detection.
    if (!expanded.value && bubble.value !== null) {
        bubble.value.scrollTop = 0;
        bubble.value.scrollLeft = 0;
    }
};

// Resolves thumbnails by path: an object URL minted here if staged locally, else re-minted from workspace bytes.
const attachmentThumbs = computed(() =>
    (props.message.attachments ?? []).map((path) => ({ name: basename(path), path, previewUrl: attachmentPreview(path) })),
);

// Whether a single image attachment may sit beside the prompt instead of stacking above it (width is handled separately
// by the @lg container query):
// - exactly one attachment, since beside costs only the taller of the two
// - an image, since anything else is a filename chip that needs its own width
// - a prompt to align against
const attachmentsAside = computed(
    () => props.message.text.length > 0 && attachmentThumbs.value.length === 1 && attachmentThumbs.value[0]?.previewUrl !== undefined,
);

// Pinned and shut, the prompt is one line and its attachments are tiles of that line's height (ChatPinnedAttachments);
// the strips above are hidden by chat.css rather than taken out, so a sound playing in one plays on.
const tiled = computed(() => pinned.value && !expanded.value && attachmentThumbs.value.length > 0);

// Absolute wall-clock minute label ("14:32"); day is omitted since ChatPane's day markers already show it (full
// date/time in the tooltip). Undefined with no sentAt.
const sentClock = computed(() => (props.message.sentAt === undefined ? undefined : formatClock(props.message.sentAt)));
// The glyph in that margin: to a pointer on the message or focus, dimmed on a phone, and for as long as its list is open.
const asideFade = computed(
    () =>
        `transition focus-visible:opacity-100 group-hover:opacity-100 ${notesOpen.value ? `opacity-100` : mobile.value ? `opacity-40` : `opacity-0`}`,
);
const sentExact = computed(() => (props.message.sentAt === undefined ? undefined : formatDateTime(props.message.sentAt)));
</script>

<template>
    <!-- The context the sandbox sent with a message that has no bubble stands ABOVE it, because it went out first: the wire
         message is the notes, a `---`, then the words (turn-preamble.ts withTurnPreamble). `chat-notes-row`: shut, it is no
         row at all, just its paperclip in the left gutter in the seam above the message (chat.css). -->
    <div v-if="notes && !bubbled" class="chat-message chat-notes-row chat-stack flex flex-col" :class="{ 'chat-doomed': doomed }">
        <ChatNotes v-model:open="notesOpen" :notes="notes" figure />
    </div>

    <!-- Delegated markdown controls (copy buttons, file links), since both live inside v-html. -->
    <!-- A folded message renders like any other row: no pin, no extra inset. -->
    <!-- Blocks within a message share the transcript's own gap (.chat-stack, --chat-gap). -->
    <!-- `data-ask-row` names the ask this row was made in, so the dock above the composer can bring it on screen (ChatAskDock). -->
    <div
        ref="row"
        class="chat-message chat-stack flex flex-col"
        :class="{
            'chat-prompt': message.role === 'user' && !defers,
            // The rows that host the pencil, which is the same set `items-end` names below: the user speaking,
            // in a bubble. It hangs in the gutter, OUTSIDE this row's box, and .chat-message paint-contains the
            // row — see .chat-gutter-host in chat.css for what that did to it.
            'chat-gutter-host': message.role === 'user' && errand === undefined,
            // Laid out however far off, so the page in it is drawn at its size before the reader gets there (chat.css).
            'chat-page-host': message.page !== undefined || message.pageAsk !== undefined,
            // Everything the user's side sent — typed or on their behalf — hangs off the same edge.
            'items-end': message.role === 'user',
            'chat-prompt-open': expanded,
            'chat-prompt-pinned': pinned,
            'chat-doomed': doomed,
            // A one-line row of the meta lane (a notice, a background job): a run of them closes up into one log (chat.css).
            'chat-message-meta': metaLine,
        }"
        :data-ask-row="askKey"
        @click="onMarkdownClick"
        @pointerdown="copyCodeFromEvent"
    >
        <!-- One line on the mark's own bar, worded as the trailer a FOLDED errand leaves on the prompt above it, so a
             turn nobody typed reads the same whichever way it landed. -->
        <ChatAsideLane v-if="errand" :icon="errand.icon" :label="errand.label" :tip="t(`chat.chatMessageView.showPrompt`)">
            <span class="min-w-0 truncate text-2xs text-subtle">↳ {{ errandSays?.label }} · {{ errandSays?.detail }}</span>
            <button
                v-if="errandSubject !== undefined"
                type="button"
                class="ui-chip ui-chip-sm shrink-0 font-medium"
                v-tooltip.top="t(`chat.chatMessageView.openBeside`)"
                @click="openClaimed(errandSubject, $event.currentTarget as Element)"
            >
                <Icon name="layout-right" class="text-2xs" />
                {{ errandSubject.label }}
            </button>
            <template #material>
                <!-- Uncapped: the lane's material around it is the capped scroll box. -->
                <pre class="chat-inset px-2.5 py-1.5 text-2xs leading-relaxed whitespace-pre-wrap">{{ message.text }}</pre>
            </template>
        </ChatAsideLane>
        <!-- Tiled, the column may take the strip a prompt leaves free on its left: that is where the tiles stand. -->
        <div v-else-if="message.role === 'user'" class="group relative flex flex-col items-end gap-1.5" :class="tiled ? `max-w-full` : `max-w-[85%]`">
            <ChatViewingChip v-if="message.editorContext" :context="message.editorContext" />
            <!-- Attachments stack above the prompt when they cannot fit beside it. -->
            <ChatAttachmentStrip
                v-if="attachmentThumbs.length"
                :attachments="attachmentThumbs"
                class="chat-prompt-attachments flex-wrap justify-end"
                :class="attachmentsAside && '@lg:hidden'"
            />
            <!-- A stuck prompt is ONE NOWRAP LINE, whose min-content is the whole prompt — and min-content is the floor
                 of `fit-content`, so this row would size itself to the entire message and paint across the pane.
                 `max-w-full` is the definite clamp that beats that floor (percentages resolve against the column
                 above); `min-w-0` on the frame is what then lets it shrink to the clamp. Both inert while it wraps. -->
            <div class="flex max-w-full items-center gap-1">
                <!-- Beside-prompt thumbnail once the panel is wide enough (attachmentsAside gates it): costs only the taller element. -->
                <ChatAttachmentStrip v-if="attachmentsAside" :attachments="attachmentThumbs" class="chat-prompt-attachments mr-1 hidden shrink-0 self-start @lg:flex" />
                <ChatPinnedAttachments v-if="tiled" :attachments="attachmentThumbs" class="mr-1" />
                <!-- The frame owns positioning for the fade and toggle chip. -->
                <div
                    v-if="message.text"
                    class="chat-surface relative min-w-0"
                    :class="{ 'chat-prompt-clamped': overflowing && !expanded }"
                >
                    <!-- `data-message-text`: the words of one message as drawn, the stretch a selection must stay inside to
                         be reported as a leak (LeakSelectionReport.vue), here and on the reply below. -->
                    <div
                        ref="bubble"
                        data-message-text
                        class="chat-prompt-text whitespace-pre-wrap px-4 py-2.5 text-xs leading-relaxed text-content"
                        :class="{ 'cursor-pointer': overflowing && !expanded }"
                        @scroll="onBubbleScroll"
                        @click="onBubbleClick"
                    >
                        {{ promptText(message) }}
                    </div>
                    <!-- Shown only when the clamp cut the text. -->
                    <button
                        v-if="overflowing"
                        type="button"
                        class="chat-prompt-toggle touch-target"
                        :aria-expanded="expanded"
                        :aria-label="expanded ? t(`chat.chatMessageView.collapseMessage`) : t(`chat.chatMessageView.expandMessage`)"
                        @click="toggleExpanded"
                    >
                        <Icon :name="expanded ? 'chevron-up' : 'chevron-down'" class="text-2xs" />
                    </button>
                </div>
                <!-- Who typed it, once more than one person speaks here. -->
                <ChatPromptAuthor :message="message" />
            </div>
            <!-- Words the sandbox has not taken yet (ChatMessage.unsent): said under them, with what a person can do about it. -->
            <ChatUnsentLine v-if="message.unsent" :message-id="message.messageId" />
            <!-- WHAT THERE IS TO KNOW ABOUT THE MESSAGE, in the margin beside it, to a pointer on it: when it was sent, and what the
                 sandbox sent along (its paperclip, or on a chat's first message the Context glyph). It costs no row height. A
                 docked pane has no margin left beside the tiles, and would cut it off. On a phone, where nothing hovers, the
                 glyph alone stands there, dimmed as the pencil is. An open list keeps its paperclip lit. -->
            <div
                v-if="(sentClock && !mobile) || notes || opening"
                class="chat-prompt-aside absolute inset-y-0 right-full mr-2 flex items-center gap-1 text-2xs whitespace-nowrap text-subtle"
                :class="tiled && `@max-lg:hidden`"
            >
                <span
                    v-if="sentClock && !mobile"
                    v-tooltip.top="sentExact"
                    class="tabular-nums opacity-0 transition-opacity group-hover:opacity-100"
                    >{{ sentClock }}</span
                >
                <button
                    v-if="notes"
                    type="button"
                    :class="ui.iconButton({ size: `xs`, tone: `subtle`, on: notesOpen }, asideFade)"
                    :aria-expanded="notesOpen"
                    :aria-label="t(`chat.chatNotes.sentMessage`)"
                    v-tooltip.top="{ title: t(`chat.chatNotes.addedContext`), note: t(`chat.chatNotes.sentMessage`) }"
                    @click="notesOpen = !notesOpen"
                >
                    <Icon name="paperclip" class="text-2xs" />
                </button>
                <ChatSystemPrompt v-else-if="opening" :conversation-id="conversation.conversationId" :notes="message.notes" :class="asideFade" />
            </div>
            <!-- Edit pencil sits in the gutter's own column (the fork mark's lane), costing no width. Taller on a phone rather than a
                 touch-target: an overlay would reach back over the bubble's own expand press. -->
            <button
                v-if="editable"
                type="button"
                class="absolute top-0 left-full flex h-7 w-[var(--chat-gutter)] cursor-pointer items-center justify-center rounded-md text-subtle transition hover:bg-overlay hover:text-content max-md:h-10"
                :class="mobile ? `opacity-40` : `opacity-0 focus-visible:opacity-100 group-hover:opacity-100`"
                v-tooltip.right="{ title: t(`chat.chatMessageView.editMessageShort`), note: t(`chat.chatMessageView.replacesWhatFollows`) }"
                :aria-label="t(`chat.words.editMessage`)"
                @click.stop="conversation.transcript.beginEdit(message)"
            >
                <Icon name="pencil" class="text-2xs" />
            </button>
        </div>
        <!-- A background job's start: its own row, since what matters about it (running, done, failed) is still changing. -->
        <ChatJobRow v-else-if="message.role === 'notice' && message.backgroundJob" :job="message.backgroundJob" />
        <!-- A low-memory hold: one line for a turn the sandbox kept, nothing for words the queue holds. -->
        <NoticeMemory v-else-if="isMemoryHold(message)" :message="message" />
        <!-- Something the agent asked a person for: a card of its own, drawn from the need's live state, which outlives the turn. -->
        <ChatAskStub v-else-if="stubbed && message.role === 'notice'" :ask-key="askKey!" />
        <NeedCard v-else-if="message.role === 'notice' && message.need" :need-id="message.need.id" :snapshot="message.need" />
        <!-- Where a home's memory starts over: a divider across the column, not a line down its edge. -->
        <NoticeFreshStart v-else-if="isFreshStart(message)" :message="message" />
        <!-- What the sandbox told the agent about its subagents: a framed event on the owner's edge, one for news back to back. -->
        <NoticeNews v-else-if="noticeTier === 'news' || (noticeTier === undefined && isNews(message))" :rows="arrivals ?? [message]" />
        <!-- What arrived for the agent, signed by its sender: one card, or one for a fleet that reported back to back. -->
        <NoticeArrival v-else-if="noticeTier === 'arrival' || (noticeTier === undefined && isArrival(message))" :rows="arrivals ?? [message]" />
        <!-- The failure the turn ended on, with its fix. -->
        <NoticeStrip v-else-if="noticeTier === 'strip'" :message="message" :incident="incident" />
        <!-- A META ROW: one event in one line, what it keeps opening in place under it (NoticeRow). -->
        <NoticeRow v-else-if="message.role === 'notice' && message.text !== ''" :message="message" :incident="incident" />
        <template v-else>
            <!-- Live marks the bubble currently receiving streamed text. -->
            <ChatTurnAsides :thinking="message.thinking" :tools="message.tools" :live="live" :merged="steps" />
            <ChatTodoList v-if="showsTodos" :todos="message.todos!" :live="live" :view="checklistView" />

            <!-- Markdown parts preserve settled DOM while the live tail updates. The read-aloud press sits in the bubble's
                 bottom corner once the reply has stopped growing, on the line of the fork mark that hangs in the gutter
                 beside it (ChatForkCut), so the answer's own presses end it together. Not in the gutter itself: this row
                 paint-contains (.chat-message), and opting every answer out of that is what long transcripts pay for.
                 Shown on hover, as the fork mark is (dimmed on a phone, and lit while it reads). -->
            <div v-if="message.text" class="group/reply relative w-full">
                <div data-message-text class="md-prose chat-markdown chat-surface-assistant w-full rounded-lg px-3.5 py-2.5" @mouseover="shielded.onHover">
                    <MarkdownParts :parts="shielded.shown.value" />
                </div>
                <ChatReadAloud
                    v-if="!live"
                    :text="message.text"
                    :read-key="message.id"
                    class="absolute right-1 bottom-0 focus-visible:opacity-100 aria-pressed:opacity-100 group-hover/reply:opacity-100"
                    :class="mobile ? `opacity-40` : `opacity-0`"
                />
            </div>
            <!-- Marks a message the user wrote in the agent's voice (composer "as agent"); the agent itself never sees this flag. -->
            <p
                v-if="message.placed"
                class="chat-meta flex items-start gap-2 text-2xs text-subtle"
                v-tooltip.top="{ title: t(`chat.chatMessageView.agentsVoice`), note: t(`chat.chatMessageView.readAsItsOwn`) }"
            >
                <span class="chat-mark"><Icon name="pencil" class="text-2xs" /></span>{{ t(`chat.chatMessageView.placedBy`) }}
            </p>

            <!-- A page the agent showed here, or a review's findings, drawn inline where its reply continues (ChatInlineBlocks). -->
            <ChatInlineBlocks v-if="message.page || message.review" :message="message" />

            <!-- The card this row holds, by its field (CARDS); every answer goes through the chat's one reply. While it waits in
                 the dock above the composer, a stub stands here for it. -->
            <ChatAskStub v-if="stubbed" :ask-key="askKey!" />
            <component :is="CARDS[card]" v-else-if="card" :message="message" :settling="settling" :reply="reply" />

            <!-- Same component ChatPane mounts at the column's foot for a turn with no bubble yet — one spinner, one status line. -->
            <ChatTurnStatus v-if="showTyping" />
        </template>

        <!-- Trailer belongs to the turn's opener, whatever it turned out to be (prompt, errand, or restored assistant text). -->
        <span v-if="trailer" class="text-2xs text-subtle"
            >↳ {{ trailer.label }}<template v-if="trailer.count > 1"> ×{{ trailer.count }}</template></span
        >
    </div>

    <!-- The notes of a message with a bubble, opened from the paperclip beside it: a row of its own, since a pinned prompt
         charges its whole height against reading room. Mounted while shut too, so find-in-page reaches a note. -->
    <div v-if="notes && bubbled" class="chat-message chat-notes-row chat-stack flex flex-col" :class="{ 'chat-doomed': doomed }">
        <ChatNotes v-model:open="notesOpen" :notes="notes" />
    </div>
</template>
