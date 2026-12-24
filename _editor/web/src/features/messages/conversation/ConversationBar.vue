<script setup lang="ts">
import { Avatar, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ChatPartner } from "../../../models/messages/conversations";
import type { partnerAvatar } from "../../../models/messages/sandboxFace";
import { tipWithShortcut } from "../../../workbench/commands/useCommands";

// WHO THE CONVERSATION IS WITH, on one line: the conversation's segment of the window's top bar (`.view-header`), blended,
// at the height and on the centre line of the agent chat's own (ChatTabs.vue), which often stands right beside it. It keeps
// to the messages' column, its face over their faces and its name over their words, so the two read as one. Only the name
// is said, and that somebody there is writing while they are; the address, whom it speaks for and when it was last heard
// from are Info's (ContactInfo.vue), a press on the name or on the (i) away. Until 2026-12-24 a second line said all three
// at all times, under a page's padding, and took 80px off the top of every conversation.

defineProps<{
    partner: ChatPartner;
    face: ReturnType<typeof partnerAvatar>;
    /** The list is not beside it: the way back is drawn here. */
    compact?: boolean;
    /** Somebody there is writing now. */
    writes: boolean;
    /** There are words to search. */
    searchable: boolean;
    finding: boolean;
    infoOpen: boolean;
}>();
const emit = defineEmits<{ back: []; find: []; info: [] }>();

const t = useT();
const { mobile } = useDevice();
// A phone's bar is a row to press with a thumb, as the chat's is there (ChatTabsMobile.vue).
const press = computed(() => (mobile.value ? `xl` : `md`));
const findTip = computed(() => tipWithShortcut(t(`sandbox.messages.chat.find`), `messages.find`));
</script>

<template>
    <!-- It keeps the room the timeline's scrollbar takes, on both sides as the timeline does, so the two columns stand on the
         same lines whatever a browser's bar measures. Under the desktop window's buttons (`data-window-corner`) the right end
         gives up their width: the left gives as much, as far as the column's own margin goes, so it stays over the messages. -->
    <header
        class="view-header view-header-blend relative z-10 overflow-hidden px-[calc(var(--ui-page-padding)-6px)] [scrollbar-gutter:stable_both-edges] [&[data-window-corner=width]]:pl-[max(calc(var(--ui-page-padding)-6px),min(var(--window-controls-width),calc((100cqw-44.5rem)/2-6px)))]"
        :class="mobile ? `h-12` : ``"
        data-conversation-bar
    >
        <div class="mx-auto flex h-full w-full max-w-[44.5rem] items-center gap-1">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: press }, mobile ? `-ml-2.5` : `-ml-1.5`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`back`)">
                <Icon name="arrow-left" />
            </button>
            <h2 class="flex min-w-0">
                <button
                    type="button"
                    class="flex min-w-0 cursor-pointer items-center gap-3 rounded-full pr-3 text-left transition-colors hover:bg-overlay"
                    :class="mobile ? `h-10` : `h-7`"
                    :aria-expanded="infoOpen"
                    data-conversation-who
                    @click="emit(`info`)"
                >
                    <Avatar :size="28" :name="partner.name" v-bind="face" aria-hidden="true" />
                    <span class="flex min-w-0 items-baseline gap-2">
                        <span class="truncate text-sm font-medium text-content" v-tooltip.bottom.overflow="partner.name">{{ partner.name }}</span>
                        <span v-if="writes" class="shrink-0 text-xs font-normal text-link" data-writes>{{ t(`sandbox.messages.chat.writing`) }}</span>
                    </span>
                </button>
            </h2>
            <div class="ml-auto flex shrink-0 items-center gap-1">
                <button
                    v-if="searchable"
                    type="button"
                    :class="ui.iconButton({ size: press, on: finding })"
                    :aria-label="t(`sandbox.messages.chat.find`)"
                    :aria-pressed="finding"
                    v-tooltip.bottom="findTip"
                    data-find
                    @click="emit(`find`)"
                >
                    <Icon name="search" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton({ size: press, on: infoOpen })"
                    :aria-label="t(`sandbox.messages.chat.info`)"
                    :aria-pressed="infoOpen"
                    v-tooltip.bottom="t(`sandbox.messages.chat.info`)"
                    data-contact-info
                    @click="emit(`info`)"
                >
                    <Icon name="info-circle" />
                </button>
            </div>
        </div>
    </header>
</template>
