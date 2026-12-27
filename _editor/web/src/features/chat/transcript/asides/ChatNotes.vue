<script setup lang="ts">
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { ref, watch } from "vue";
import ChatSpineNode from "./ChatSpineNode.vue";
import { useT } from "@intentic/ui/i18n";

const t = useT();

// The context the sandbox added to a message, as the LIST of what was added, each note opening to its own words: the titles
// answer "what went with this" without charging the reader for the text of five notes to find out. These are things
// attached to that message, not words the user wrote, so a paperclip opens them.
//
// Where the message is the reader's own bubble, that paperclip stands beside it with the time it was sent and the list opens
// under it (ChatMessageView). Until 2026-12-27 it always stood in the left gutter, in the seam above the message, which on a
// wide pane is a hand's breadth from the bubble at the other edge: the owner read it as a stray mark. A row with no bubble
// keeps it there (`figure`, `.chat-notes-row` in chat.css), above because the model reads the notes before the words.

defineProps<{
    notes: readonly TurnNote[];
    // Its paperclip is drawn here, on the spine; without it the host draws the press.
    figure?: boolean;
}>();

const open = defineModel<boolean>("open", { required: true });
// The list find-in-page opened: shown at once, since the browser scrolls to the match before a reveal would finish.
const found = ref(false);
watch(open, (value) => {
    if (!value) {
        found.value = false;
    }
});

// One note open at a time: the list is what the figure is for, and two open notes bury it.
const opened = ref<string>();
const toggle = (title: string): void => {
    opened.value = opened.value === title ? undefined : title;
};

// Strips a leading markdown heading (first line only); the row's own label already names the note.
const body = (text: string): string => text.replace(/^#{1,6} .*(\n|$)/, ``).trim();
</script>

<template>
    <div class="flex w-full flex-col">
        <div v-if="figure" class="chat-spine-bar">
            <ChatSpineNode
                icon="paperclip"
                :open="open"
                :label="t(`chat.chatNotes.sentMessage`)"
                :tip="{ title: t(`chat.chatNotes.addedContext`), note: t(`chat.chatNotes.sentMessage`) }"
                @toggle="open = !open"
            />
        </div>
        <!-- Shut until found rather than absent, so find-in-page reaches the list, and a note inside it, and opens both.
             The list is the one scroll box: a note scrolling inside it would be a scroller under a shut list
             (`.chat-mark-material` in chat.css). -->
        <div
            :tabindex="open ? 0 : undefined"
            role="region"
            :aria-label="t(`chat.chatNotes.sentMessage`)"
            class="chat-mark-material chat-spine-material chat-inset max-h-80 overflow-auto"
            :class="found && `chat-mark-found`"
            :hidden.attr="open ? undefined : `until-found`"
            @beforematch="
                found = true;
                open = true;
            "
        >
            <div class="flex w-full flex-col text-2xs leading-relaxed">
                <div v-for="note in notes" :key="note.title" class="flex flex-col">
                    <button
                        type="button"
                        class="flex items-center gap-1.5 px-2.5 py-1 text-left transition-colors hover:text-content max-md:py-2.5"
                        :class="opened === note.title ? `text-content` : `text-muted`"
                        :aria-expanded="opened === note.title"
                        @click="toggle(note.title)"
                    >
                        <Icon :name="opened === note.title ? `chevron-down` : `chevron-right`" class="shrink-0 text-2xs" />
                        <span class="min-w-0 truncate font-medium">{{ note.title }}</span>
                    </button>
                    <!-- Shut until found rather than absent, so find-in-page reaches a note and opens it. -->
                    <div :hidden.attr="opened === note.title ? undefined : `until-found`" @beforematch="opened = note.title">
                        <!-- Scrolled, not clamped: one note here is the whole project map, and the list around it caps it. -->
                        <p class="px-2.5 pb-1.5 pl-7 whitespace-pre-wrap">{{ body(note.text) }}</p>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
