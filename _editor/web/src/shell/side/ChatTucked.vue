<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { useTemplateRef } from "vue";
import { commandShortcut } from "../../workbench/commands/useCommands";

// THE CHAT, TUCKED AWAY: a bookmark on the window's right edge (models/conversations/panel/chatPanelLayout.ts `chatTucked`).
// The chat stays mounted behind the edge, so a press here brings it back as it was left; its composer waits in the quick
// bar meanwhile (ChatQuickBar.vue), which also says whether an agent is working or asking.
// A tab, not a column: the folded chat takes no width, so the page runs to the window's edge and its bar to the corner.
// Until 2026-12-03 it was a 32px strip the full height of the window, and in the desktop app the window's 40px ✕ sat
// half on it and half on the bar beside it. Halfway down the edge, not under the ✕: a page's own actions sit at the top
// right of its title row (Workspace's Bring a project in), and a miss there would close the window.

const emit = defineEmits<{ reveal: [] }>();

const t = useT();

const press = useTemplateRef<HTMLButtonElement>(`press`);
// The panel hands the keyboard here when it tucks the chat away from a press inside it.
const focus = (): void => press.value?.focus();
defineExpose({ focus });
</script>

<template>
    <!-- Fixed to the viewport, so it stays on the edge whatever column the panel leaves; slides out a little on hover. -->
    <button
        ref="press"
        type="button"
        class="side-chat-tucked touch-target fixed top-1/2 right-0 z-30 flex w-7 -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-lg border border-r-0 border-line bg-card/85 py-3 text-muted shadow-lg backdrop-blur-md transition-[width,color,background-color,border-color] hover:w-8 hover:border-line-strong hover:bg-overlay hover:text-content motion-reduce:transition-none"
        :aria-label="t(`shell.sidePanel.showChat`)"
        v-tooltip.left="{ title: t(`shell.sidePanel.showChat`), keys: commandShortcut(`chat.toggleTucked`) }"
        @click="emit('reveal')"
    >
        <Icon name="comments" class="text-sm" />
        <Icon name="chevrons-left" class="text-xs" />
    </button>
</template>
