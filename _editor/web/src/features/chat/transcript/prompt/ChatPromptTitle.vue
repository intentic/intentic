<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatPinnedAttachments from "../attachments/ChatPinnedAttachments.vue";
import ChatPromptAuthor from "../ChatPromptAuthor.vue";
import { watchClamp } from "../clampWatch";
import ChatPromptEdit from "./ChatPromptEdit.vue";

/* A prompt as the title of its turn: one line at the transcript's top edge from when its bubble has rolled up there until its
   answer has passed (promptPins.ts), and all of it at a press. It lies over the turn in a track of its own, so coming, going
   and opening move nothing in the transcript. */

const { message, text, attachments, trailer } = defineProps<{
    message: ChatMessage;
    // The prompt as the reader sees it (ChatMessageView `promptText`).
    text: string;
    attachments: readonly { readonly name: string; readonly path: string; readonly previewUrl?: string }[];
    // What else keeps this turn going, as under the prompt itself.
    trailer?: string | undefined;
}>();
const t = useT();

// More than one line holds in the widest pane; a pasted log is not laid out whole for the start of it.
const TITLE_CHARS = 400;
const open = ref(false);
const shown = computed(() => (open.value ? text : text.slice(0, TITLE_CHARS)));

// Open, the box holds everything there is, which is no answer to whether one line does.
const words = useTemplateRef<HTMLElement>(`words`);
const cut = ref(false);
watch(
    words,
    (element, _previous, onCleanup) => {
        if (element !== null) {
            onCleanup(
                watchClamp(element, ({ overflowing }) => {
                    if (!open.value) {
                        cut.value = overflowing;
                    }
                }),
            );
        }
    },
    { immediate: true, flush: `post` },
);

// Anything else sticky inside the turn parks below the title (`--chat-pin`, chat.css). Left standing once the title goes:
// nothing in the turn reads it until the next one, and every write restyles the whole turn.
const title = useTemplateRef<HTMLElement>(`title`);
watch(
    title,
    (element, _previous, onCleanup) => {
        const turn = element?.closest<HTMLElement>(`.chat-pin-host`);
        if (!element || !turn) {
            return;
        }
        const observer = new ResizeObserver(() => {
            const cover = `${element.offsetHeight}px`;
            if (turn.style.getPropertyValue(`--chat-pin`) !== cover) {
                turn.style.setProperty(`--chat-pin`, cover);
            }
        });
        observer.observe(element);
        onCleanup(() => observer.disconnect());
    },
    { immediate: true, flush: `post` },
);

// One direction only, and not at the end of a drag over the words.
const onWords = (): void => {
    const selection = words.value?.ownerDocument.defaultView?.getSelection();
    if (cut.value && selection?.isCollapsed !== false) {
        open.value = true;
    }
};
const toggle = (): void => {
    open.value = !open.value;
    if (!open.value && words.value !== null) {
        words.value.scrollTop = 0;
    }
};
</script>

<template>
    <div class="chat-title-track">
        <div ref="title" class="chat-title flex flex-col items-end" :class="{ 'chat-prompt-open': open }">
            <div class="chat-title-line group relative flex items-center gap-1">
                <ChatPinnedAttachments v-if="attachments.length > 0" :attachments="attachments" class="mr-1 self-start" />
                <!-- One nowrap line's min-content is the whole prompt; `min-w-0` lets the bubble shrink to the line's own width. -->
                <div v-if="text" class="chat-surface relative min-w-0" :class="{ 'chat-prompt-clamped': cut && !open }">
                    <!-- The prompt itself, a scroll above, is what a screen reader reads. -->
                    <div
                        ref="words"
                        aria-hidden="true"
                        class="chat-prompt-text whitespace-pre-wrap px-4 py-2.5 text-xs leading-relaxed text-content"
                        :class="{ 'cursor-pointer': cut && !open }"
                        @click="onWords"
                    >
                        {{ shown }}
                    </div>
                    <button
                        v-if="cut"
                        type="button"
                        class="chat-prompt-toggle touch-target"
                        :aria-expanded="open"
                        :aria-label="open ? t(`chat.chatMessageView.collapseMessage`) : t(`chat.chatMessageView.expandMessage`)"
                        @click="toggle"
                    >
                        <Icon :name="open ? 'chevron-up' : 'chevron-down'" class="text-2xs" />
                    </button>
                </div>
                <ChatPromptAuthor :message="message" />
                <ChatPromptEdit :message="message" />
            </div>
            <span v-if="trailer" class="mt-1.5 text-2xs text-subtle">{{ trailer }}</span>
        </div>
    </div>
</template>
