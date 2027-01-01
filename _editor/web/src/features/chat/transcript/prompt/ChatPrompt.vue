<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { saidAtOf } from "../../../../models/conversations/transcript/rowTimes";
import ChatClock from "../asides/ChatClock.vue";
import { watchClamp } from "../clampWatch";
import { pinPrompt, type PromptStand } from "../promptPins";
import ChatPromptTitle from "./ChatPromptTitle.vue";
import { promptWords } from "./promptWords";

/* A PROMPT IN ITS BUBBLE, and as the title of its turn once the bubble has rolled up at the top (ChatPromptTitle): the row
   a turn opens on, in the chat and on a published page alike. It is drawn from the message alone; what only a live chat
   has to offer on it (the pencil, who typed it, what the sandbox sent along) comes in through the slots. */

const { message, attached, beside, trailer, defers } = defineProps<{
    message: ChatMessage;
    // It went out with files, which the `files` slot draws: over the prompt, and beside it too where one picture is all
    // there is, for a pane wide enough to seat it there.
    attached?: boolean;
    beside?: boolean;
    // What else keeps this turn going (promptWords.ts trailerOf).
    trailer?: string | undefined;
    // Folded into the turn above it: it never pins, since sticking it would cover the prompt it defers to.
    defers?: boolean;
    // It would be discarded by the pending edit: a preview only.
    doomed?: boolean;
}>();
const slots = defineSlots<{
    // What the reader had open as they sent it, over everything else.
    before?: () => unknown;
    // `seat` is where it stands, as the classes its row takes.
    files?: (place: { seat: string }) => unknown;
    // Its files again, a tile each on the title's one line.
    tiles?: () => unknown;
    // Who typed it, and the pencil: on the bubble and on the title alike.
    author?: () => unknown;
    edit?: () => unknown;
    // What else there is to know about it, beside the time it was sent.
    margin?: () => unknown;
}>();

const t = useT();
const words = computed(() => promptWords(message));
// When it was said, for the clock in the margin: the minute alone, since the day stands over the first turn sent on it.
const saidAt = computed(() => saidAtOf(message));

// The bubble's height and whether the clamp (.chat-prompt-text) cut it: both depend on wrap width, so they are measured with
// every other prompt's in one pass (clampWatch.ts), not guessed from the text. An open one is not asked whether it is cut:
// the box always fits then, and the answer would take its collapse away.
const bubble = useTemplateRef<HTMLElement>(`bubble`);
const overflowing = ref(false);
const tall = ref(0);
const expanded = ref(false);
watch(
    bubble,
    (element, _previous, onCleanup) => {
        if (element === null) {
            overflowing.value = false;
            tall.value = 0;
            return;
        }
        onCleanup(
            watchClamp(element, (size) => {
                tall.value = size.height;
                if (!expanded.value) {
                    overflowing.value = size.overflowing;
                }
            }),
        );
    },
    { immediate: true, flush: `post` },
);

// Whether the prompt has rolled up to the top edge and stands there as its turn's title (ChatPromptTitle), which CSS can't
// ask, and whether it is about to. Measured by the scroller's one watcher over all its prompts (promptPins.ts), not by one
// per prompt.
const near = ref(false);
const pinned = ref(false);
const room = ref<number>();
const bubbleRow = useTemplateRef<HTMLElement>(`bubbleRow`);
const bubbleFrame = useTemplateRef<HTMLElement>(`bubbleFrame`);
const stands = (stand: PromptStand): void => {
    near.value = stand.near;
    pinned.value = stand.pinned;
    room.value = stand.room;
};
// What the row and its title both work their way out from (chat.css `.chat-prompt-dock`).
const wayIn = computed(() => ({
    ...(tall.value > 0 && { "--chat-prompt-tall": `${tall.value}px` }),
    ...(room.value !== undefined && { "--chat-room": `${room.value}px` }),
}));
const mark = useTemplateRef<HTMLElement>(`mark`);

watch(
    mark,
    (element, _previous, onCleanup) => {
        near.value = false;
        pinned.value = false;
        // One prompt is a turn's title: the one the others in it are folded onto.
        const scroller = element?.closest<HTMLElement>(`.chat-scroller`);
        const turn = element?.closest<HTMLElement>(`.chat-pin-host`);
        if (!element || !scroller || !turn || defers) {
            return;
        }
        onCleanup(pinPrompt(scroller, { turn, mark: element, stands }));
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
// and scroll the spot it jumped to back into the middle.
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
</script>

<template>
    <!-- It hangs off the reader's edge. The pencil hangs in the gutter, OUTSIDE this row's box, and .chat-message
         paint-contains the row: see .chat-gutter-host in chat.css for what that did to it. -->
    <div
        class="chat-message chat-gutter-host chat-stack flex flex-col items-end"
        :class="{
            'chat-prompt': !defers,
            'chat-prompt-open': expanded,
            'chat-prompt-near': near,
            'chat-prompt-pinned': pinned,
            'chat-doomed': doomed,
        }"
    >
        <div ref="bubbleRow" class="chat-prompt-dock chat-clock-host group relative flex max-w-[85%] flex-col items-end gap-1.5" :style="wayIn">
            <slot name="before" />
            <!-- Attachments stack above the prompt when they cannot fit beside it. -->
            <slot v-if="attached" name="files" :seat="`chat-prompt-files flex-wrap justify-end ${beside ? `@lg:hidden` : ``}`" />
            <div class="flex max-w-full items-center gap-1">
                <!-- Beside the prompt once the panel is wide enough: it then costs only the taller element. -->
                <slot v-if="attached && beside" name="files" seat="chat-prompt-files mr-1 hidden shrink-0 self-start @lg:flex" />
                <!-- The frame owns positioning for the toggle chip, which rides the bubble's bottom edge as it rolls up. -->
                <div v-if="message.text" ref="bubbleFrame" class="chat-surface chat-prompt-frame" :class="{ 'chat-prompt-clamped': overflowing && !expanded }">
                    <!-- At the top edge the bubble rolls up under its first line at the pace of the scroll, by position alone (chat.css). -->
                    <div class="chat-prompt-fold">
                        <div class="chat-prompt-face" aria-hidden="true"></div>
                        <div class="chat-prompt-words">
                            <!-- `data-message-text`: the words of one message as drawn, the stretch a selection must stay inside to
                                 be reported as a leak (LeakSelectionReport.vue), here and on a reply (ChatReply.vue). -->
                            <div
                                ref="bubble"
                                data-message-text
                                class="chat-prompt-text whitespace-pre-wrap px-4 py-2.5 text-xs leading-relaxed text-content"
                                :class="{ 'cursor-pointer': overflowing && !expanded }"
                                @scroll="onBubbleScroll"
                                @click="onBubbleClick"
                            >
                                {{ words }}
                            </div>
                        </div>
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
                <slot name="author" />
            </div>
            <!-- WHAT THERE IS TO KNOW ABOUT THE MESSAGE, in the margin beside it, to a pointer on it: when it was sent, and what
                 the sandbox sent along (its paperclip, or on a chat's first message the Context glyph). It costs no row height. A
                 docked pane has no margin left beside the tiles, and would cut it off. On a phone, where nothing hovers, the
                 glyph stands there, dimmed as the pencil is, and the time comes to a tap. An open list keeps its paperclip lit. -->
            <div v-if="saidAt !== undefined || slots.margin" class="chat-prompt-margin pointer-events-none absolute inset-0 flex items-center">
                <div class="chat-prompt-aside chat-prompt-beside pointer-events-auto flex shrink-0 items-center gap-1 text-2xs whitespace-nowrap text-subtle">
                    <ChatClock :at="saidAt" />
                    <slot name="margin" />
                </div>
            </div>
            <slot name="edit" />
            <!-- The stretch of scroll in which the bubble becomes its turn's title (chat.css, promptPins.ts). -->
            <i ref="mark" class="chat-prompt-mark" aria-hidden="true"></i>
        </div>
        <span v-if="trailer" class="text-2xs text-subtle">{{ trailer }}</span>
    </div>

    <!-- The prompt as its turn's title, from shortly before it is rolled up at the top. -->
    <ChatPromptTitle
        v-if="near"
        :text="words"
        :trailer="trailer"
        :held="pinned"
        :dock="bubbleRow"
        :frame="bubbleFrame"
        :class="{ 'chat-doomed': doomed }"
        :style="wayIn"
    >
        <template v-if="attached" #tiles><slot name="tiles" /></template>
        <template #author><slot name="author" /></template>
        <template #edit><slot name="edit" /></template>
    </ChatPromptTitle>
</template>
