<script setup lang="ts">
import { useTemplateRef } from "vue";
import ChatTucked from "./ChatTucked.vue";
import type { SideStripItem } from "./SideStrip.vue";
import SideTucked from "./SideTucked.vue";

// THE BOOKMARK ON THE WINDOW'S RIGHT EDGE: everything the side panel folds onto that edge rides in this one tab
// (SidePanel.vue). The opened tabs' icons come first, when they were tucked with no open chat between them and the edge
// (sideLayout.ts `sideTuckedStrip`), then the folded chat's press (ChatTucked.vue). Nothing folds into a strip on the
// window's edge: the desktop app's 40px ✕ sat half on such a strip and half on the bar beside it, and until 2026-12-03
// the chat's bookmark stood on top of the tabs' strip.
// Halfway down the edge, not under the ✕: a page's own actions sit at the top right of its title row (Workspace's Bring a
// project in), and a miss there would close the window. It takes no width, so the page runs to the window's edge and its
// bar to the corner. Presentational, like SideTucked: the panel owns the lists and answers every press.

const { tabs, active, chat } = defineProps<{
    // The tucked tabs riding here; empty while they stand open, or as a strip beside the open chat.
    tabs: readonly SideStripItem[];
    active: string | undefined;
    // The chat folded into the bookmark.
    chat: boolean;
}>();
const emit = defineEmits<{
    reveal: [id: string];
    revealChat: [];
    close: [id: string];
    contextmenu: [id: string | undefined, event: MouseEvent];
    glance: [id: string, icon: HTMLElement, now: boolean];
    unglance: [];
}>();

const tabsEl = useTemplateRef<InstanceType<typeof SideTucked>>(`tabsEl`);
const chatEl = useTemplateRef<InstanceType<typeof ChatTucked>>(`chatEl`);
// The panel hands the keyboard here when it folds something away from a press inside it.
defineExpose({ focusTabs: () => tabsEl.value?.focusActive(), focusChat: () => chatEl.value?.focus() });
</script>

<template>
    <!-- Fixed to the viewport, so it stays on the edge whatever column the panel leaves; slides out a little on hover. -->
    <div
        class="side-bookmark fixed top-1/2 right-0 z-30 flex max-h-[calc(100dvh-6rem)] w-7 -translate-y-1/2 flex-col items-center rounded-l-lg border border-r-0 border-line bg-card/85 shadow-lg backdrop-blur-md transition-[width,background-color,border-color] hover:w-8 hover:border-line-strong hover:bg-overlay motion-reduce:transition-none"
    >
        <SideTucked
            v-if="tabs.length > 0"
            ref="tabsEl"
            edge
            :tabs="tabs"
            :active="active"
            @reveal="(id) => emit('reveal', id)"
            @close="(id) => emit('close', id)"
            @contextmenu="(id, event) => emit('contextmenu', id, event)"
            @glance="(id, icon, now) => emit('glance', id, icon, now)"
            @unglance="emit('unglance')"
        />
        <div v-if="tabs.length > 0 && chat" class="h-px w-4 shrink-0 bg-line" aria-hidden="true"></div>
        <ChatTucked v-if="chat" ref="chatEl" @reveal="emit('revealChat')" />
    </div>
</template>
