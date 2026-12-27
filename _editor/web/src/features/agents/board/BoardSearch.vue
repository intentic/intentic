<!-- The board's filter field, in its header (AgentsView). On a slim board (boardGrid.ts `CardFit`) it folds to its glyph,
     since a field squeezed beside the owner filter showed "Filt" and nothing more: pressed, or reached by its command, it
     opens and takes the header's row (`open`, which the header hides its other groups by), and it folds again on leaving
     it with nothing typed. With a query in it, it stays open.
     How many matches the board holds is said inside the field, as a find bar says it (2026-12-24: it was "49 of 84" at the
     header's far end, past the metrics), and Enter or the arrows walk them from it (foundCard.ts). -->
<script setup lang="ts">
import { SearchBar, ui, useLoadingReveal } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, useTemplateRef } from "vue";
import { formatChord, isApplePlatform } from "../../../workbench/commands/keybindings";
import type { useAgentFilter } from "./useAgentFilter";

const { filter, folds, tally = `` } = defineProps<{
    // Its words, its case rule, and whether an answer is still on its way. Handed over whole and read here alone: a word
    // bound in the board's own template had the board drawn again on every letter, ahead of the letter itself.
    filter: Pick<ReturnType<typeof useAgentFilter>, "query" | "matchCase" | "partial">;
    // Whether the board is slim enough to fold it.
    folds: boolean;
    dense: boolean;
    // Where the open field sits in the header row.
    fieldClass: string;
    // How many matches there are, or which of them the reader stands on; empty while there is nothing to say.
    tally?: string;
}>();
// A key that walks the matches: on to the next, or back to the one before.
const emit = defineEmits<{ step: [event: KeyboardEvent, by: 1 | -1] }>();
const { query, matchCase, partial } = filter;
// The magnifier turns only once an answer is late, counted from the last letter: asked again on every pause of the typing
// and answered in a blink, it spun and stopped on every word, which read as a board struggling with it.
const LATE_MS = 450;
const slow = useLoadingReveal(
    partial,
    query,
    () => 0,
    () => LATE_MS,
);
const open = defineModel<boolean>("open", { default: false });

const t = useT();
const field = useTemplateRef<InstanceType<typeof SearchBar>>(`field`);
const folded = computed(() => folds && !open.value && query.value === ``);
const focus = async (select?: boolean): Promise<void> => {
    open.value = true;
    await nextTick();
    field.value?.focus(select);
};
const leave = (): void => {
    if (query.value === ``) {
        open.value = false;
    }
};
defineExpose({ focus });
const apple = isApplePlatform();
const tallyTip = computed(() => ({
    title: t(`agents.boardLanes.nextMatch`),
    keys: formatChord(`enter`, apple),
    rows: [{ label: t(`agents.boardLanes.previousMatch`), value: formatChord(`shift+enter`, apple) }],
}));
</script>

<template>
    <button
        v-if="folded"
        type="button"
        :class="ui.iconButton({}, `shrink-0`)"
        :aria-label="t(`agents.agentsView.filterAgentsByMessages`)"
        v-tooltip.bottom="t(`ui.action.filter`)"
        @click="focus()"
    >
        <Icon name="search" class="text-xs" />
    </button>
    <SearchBar
        v-else
        ref="field"
        v-model="query"
        v-model:match-case="matchCase"
        variant="field"
        :dense="dense"
        clearable
        :busy="slow"
        :aria-label="t(`agents.agentsView.filterAgentsByMessages`)"
        :placeholder="t(`agents.words.filterByMessages`)"
        :class="folds ? 'min-w-0 flex-1' : fieldClass"
        @keydown.enter="(event: KeyboardEvent) => emit(`step`, event, event.shiftKey ? -1 : 1)"
        @keydown.down="(event: KeyboardEvent) => emit(`step`, event, 1)"
        @keydown.up="(event: KeyboardEvent) => emit(`step`, event, -1)"
        @focusout="leave"
    >
        <template v-if="tally !== ``" #controls>
            <span role="status" v-tooltip.bottom="tallyTip" class="mr-1 whitespace-nowrap text-2xs tabular-nums text-subtle" data-tally>{{ tally }}</span>
        </template>
    </SearchBar>
</template>
