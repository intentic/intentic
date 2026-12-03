<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { useTemplateRef } from "vue";
import { commandShortcut } from "../../workbench/commands/useCommands";

// THE CHAT, TUCKED AWAY: its press in the bookmark on the window's right edge (SideBookmark.vue,
// models/conversations/panel/chatPanelLayout.ts `chatTucked`), under the opened tabs' icons when they are tucked there too.
// The chat stays mounted behind the edge, so a press here brings it back as it was left; its composer waits in the quick
// bar meanwhile (ChatQuickBar.vue), which also says whether an agent is working or asking.
// A tab, not a column: the folded chat takes no width. Until 2026-12-03 it was a 32px strip the full height of the window,
// and in the desktop app the window's 40px ✕ sat half on it and half on the bar beside it.

const emit = defineEmits<{ reveal: [] }>();

const t = useT();

const press = useTemplateRef<HTMLButtonElement>(`press`);
// The panel hands the keyboard here when it tucks the chat away from a press inside it.
const focus = (): void => press.value?.focus();
defineExpose({ focus });
</script>

<template>
    <button
        ref="press"
        type="button"
        class="side-chat-tucked touch-target flex w-full shrink-0 flex-col items-center gap-1.5 py-3 text-muted transition-colors hover:text-content motion-reduce:transition-none"
        :aria-label="t(`shell.sidePanel.showChat`)"
        v-tooltip.left="{ title: t(`shell.sidePanel.showChat`), keys: commandShortcut(`chat.toggleTucked`) }"
        @click="emit('reveal')"
    >
        <Icon name="comments" class="text-sm" />
        <Icon name="chevrons-left" class="text-xs" />
    </button>
</template>
