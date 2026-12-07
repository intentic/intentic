<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { tipWithShortcut } from "../../../workbench/commands/useCommands";
import { type StopView, stopWords } from "./terminalStops";

// A pill's stop, in place of its busy dot: after Ctrl+C a spinner and the seconds, with Force quit once the program is
// slow to let go; then, briefly, how it ended (terminalStops.ts).

const { view, canForce } = defineProps<{ view: StopView; canForce: boolean }>();
const emit = defineEmits<{ forceQuit: [] }>();
</script>

<template>
    <span
        class="flex shrink-0 items-center gap-1 whitespace-nowrap text-[0.6rem] tabular-nums"
        :class="view.kind === 'stopping' ? 'text-content' : 'text-muted'"
        data-term-stop
    >
        <Icon v-if="view.kind === 'stopping'" name="spinner" spin class="text-[0.6rem] text-link" />
        <span>{{ stopWords(view) }}</span>
        <button
            v-if="view.kind === 'stopping' && view.offersForce && canForce"
            type="button"
            :class="ui.textButton({ tone: `danger`, size: `xs`, flush: true }, `font-medium`)"
            v-tooltip.top="tipWithShortcut(t(`terminal.terminalStops.forceQuitHint`), `terminal.forceQuit`)"
            @click.stop="emit(`forceQuit`)"
            @dblclick.stop
        >
            {{ t(`terminal.terminalStops.forceQuit`) }}
        </button>
    </span>
</template>
