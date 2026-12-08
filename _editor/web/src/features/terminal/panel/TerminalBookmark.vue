<script setup lang="ts">
import { formatCount } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { commandShortcut } from "../../../workbench/commands/useCommands";

// THE TERMINAL, TUCKED AWAY: a bookmark on the window's bottom edge, the docked panel's own counterpart of the side chat's
// on the right (shell/side/ChatTucked.vue). The reader tucks the panel by dragging its top edge past half its floor
// (usePanelHeight.ts); the panel stays mounted at its height under the page, so a press here brings it back as it was left.
// A tab, not a bar: a strip of the panel's tabs along the whole bottom would cost every page a row for what one glance
// at the bookmark says, how many terminals there are and whether one is waiting on the reader. The panel places it at
// the bottom right of the page: the notification lane holds the bottom left, the tucked chat's quick bar the middle.

const { count, asking } = defineProps<{
    // The terminals behind it.
    count: number;
    // An agent waits on the reader in one of them (useTerminalHelp.ts).
    asking: boolean;
}>();
const emit = defineEmits<{ reveal: [] }>();

const t = useT();

const label = computed(() => (asking ? `${t(`terminal.terminalPanel.showTerminal`)}, ${t(`chat.words.agentNeedsHelp`)}` : t(`terminal.terminalPanel.showTerminal`)));

const press = useTemplateRef<HTMLButtonElement>(`press`);
// The panel hands the keyboard here when it tucks away from a press inside it.
const focus = (): void => press.value?.focus();
defineExpose({ focus });
</script>

<template>
    <!-- Grows a little upward on hover, as the chat's bookmark slides out of its edge. -->
    <button
        ref="press"
        type="button"
        class="terminal-bookmark z-30 flex h-7 items-center gap-1.5 rounded-t-lg border border-b-0 border-line bg-card/85 px-2.5 text-muted shadow-lg backdrop-blur-md transition-[height,color,background-color,border-color] hover:h-8 hover:border-line-strong hover:bg-overlay hover:text-content motion-reduce:transition-none"
        :aria-label="label"
        v-tooltip.top="{ title: t(`terminal.terminalPanel.showTerminal`), keys: commandShortcut(`terminal.toggle`) }"
        @click="emit('reveal')"
    >
        <Icon name="terminal" class="text-sm" />
        <span v-if="count > 0" class="font-mono text-2xs tabular-nums">{{ formatCount(count) }}</span>
        <span v-if="asking" class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
        <Icon name="chevrons-up" class="text-xs" />
    </button>
</template>
