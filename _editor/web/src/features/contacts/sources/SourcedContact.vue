<script setup lang="ts">
import type { ContactEntry } from "@intentic/extension-api";
import { Avatar, ui, useDevice } from "@intentic/ui";
import { loadChunk } from "@intentic/ui/chunk";
import { useT } from "@intentic/ui/i18n";
import { computed, defineAsyncComponent } from "vue";
import ViewBoundary from "../../../components/crash/ViewBoundary.vue";
import { sideViewOf } from "../../../workbench/side/sideViews";

// A CONVERSATION AN EXTENSION BROUGHT (contactSources.ts), where a contact's own stands: who it is with on the page's bar, at
// the height and in the column of a contact's (ConversationBar.vue), and the extension's side view under it.

const { sideView, entry, compact } = defineProps<{
    /** The side view that draws it, by the id the side panel knows it under. */
    sideView: string;
    entry: ContactEntry;
    /** The pane is alone on the screen: the bar holds the way back to the list. */
    compact: boolean;
}>();
const emit = defineEmits<{ readonly closed: [] }>();

const t = useT();
const { mobile } = useDevice();
const press = computed(() => (mobile.value ? `lg` : `sm`));
const body = computed(() => {
    const view = sideViewOf(sideView);
    return view === undefined ? undefined : defineAsyncComponent(() => loadChunk(view.component));
});
</script>

<template>
    <section class="flex min-h-0 flex-1 flex-col" :data-sourced-contact="entry.id">
        <header
            class="view-header view-header-blend relative z-10 overflow-hidden px-[calc(var(--ui-page-padding)-6px)] [scrollbar-gutter:stable_both-edges] [&[data-window-corner=width]]:pl-[max(calc(var(--ui-page-padding)-6px),min(var(--window-controls-width),calc((100cqw-44.5rem)/2-6px)))]"
            :class="mobile ? `h-12` : ``"
            data-conversation-bar
        >
            <div class="mx-auto flex h-full w-full max-w-[44.5rem] items-center gap-1">
                <button v-if="compact" type="button" :class="ui.iconButton({ size: press }, mobile ? `-ml-2.5` : `-ml-1.5`)" :aria-label="t(`sandbox.contacts.chat.back`)" @click="emit(`closed`)">
                    <Icon name="arrow-left" />
                </button>
                <h2 class="flex min-w-0 items-center gap-3">
                    <Avatar :size="28" :name="entry.name" aria-hidden="true" />
                    <span class="truncate text-sm font-medium text-content" v-tooltip.bottom.overflow="entry.name">{{ entry.name }}</span>
                </h2>
            </div>
        </header>
        <ViewBoundary :at="entry.id"><component :is="body" v-if="body" :key="entry.id" :input="{ contact: entry.id }" /></ViewBoundary>
    </section>
</template>
