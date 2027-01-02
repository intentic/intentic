<!-- One run of a lane's cards (laneGroups.ts), the cards being its slot. The lane's own order leads: raised cards, or the
     rows of one sheet (`lane-sheet`, styles.css) in the lanes that ask nothing of the reader (AgentsView `onSheet`). Every
     other group (Up next, Can wait, Drafts, Finished's routines, Posts & actions) is ONE PANEL holding its name and its cards as rows (`ground-rows`,
     styles.css), so what belongs to it is said by what it stands on. Until 2026-12-26 a name on a hairline as wide as the
     lane parted Active's groups, one more edge between cards that are all edges. On a mini or tile board, whose cards are
     slimmer than a row, the name stands over them instead. -->
<script setup lang="ts">
import { Fold } from "@intentic/ui";
import { computed } from "vue";
import ActiveGroupHead from "./ActiveGroupHead.vue";
import type { LaneFill } from "./view/laneFill";
import { type LaneGroup, toggleFold } from "./view/laneGroups";

const props = defineProps<{
    group: LaneGroup;
    // The board has the width for rows (AgentCard `row`), and so for the panel they rest on.
    rows: boolean;
    // The lane spans the board in two columns of cards (boardGrid's ledger), and a panel's rows with it.
    spans: boolean;
    // The lane's own order lies on one sheet, its cards told apart by the space between them and not each by an edge of its own.
    sheet: boolean;
    // How much of the lane's own order is drawn yet (laneFill.ts). Read here, so a step redraws this block, not the board.
    fill: Pick<LaneFill, `rest` | `attachSpacer`>;
}>();

const PANEL = `ground-rows board-plate sheet-ground px-1`;
// NO WASH UNDER THE POINTER ON THE HEAD: the first row begins where it ends, so a fill there ran into that row's own
// (2026-12-27, the owner), and a gap to part them is height the lane needs. Its ink answers instead, name and chevron, and
// with no fill to hold it is lower than a row; under a finger it keeps a row's height. In a panel its name starts over the
// rows' rings and its chevron ends over their last words: a row's own inset.
const HEAD = `gap-1.5 rounded-lg text-2xs text-muted transition-colors hover:text-content`;
// Keep the panel's extra space inside the fold so it moves with the rows. A folded group can still show the selected card.
const holdsRows = computed(() => props.group.shown.length > 0 || (props.group.beside > 0 && !props.group.folded));
const head = computed(() => {
    if (!props.rows) {
        return `${HEAD} lane-words px-1`;
    }
    return `${HEAD} px-3 py-1.5 pointer-coarse:py-2 ${holdsRows.value ? `mt-1.5 pointer-coarse:mt-2` : `pointer-coarse:my-1`}`;
});
const body = computed(() => {
    const space = holdsRows.value ? (props.rows ? `pb-2` : `mt-2.5`) : ``;
    return [props.rows ? `gap-px` : `gap-4`, props.spans ? `grid grid-cols-2 items-start` : `flex flex-col`, space].join(` `);
});
const run = computed(() => (props.sheet ? `lane-sheet ground-rows flex flex-col` : props.spans ? `grid grid-cols-2 items-start gap-4` : `flex flex-col gap-4`));
</script>

<template>
    <!-- `data-lane-panel` moves as one (laneMotion.ts); `data-routines` is what Finished's corner fit keeps clear (cornerCut.ts). -->
    <Fold
        v-if="group.headed"
        :open="!group.folded"
        :data-fold-open="!group.folded"
        class="col-span-full"
        :class="rows ? PANEL : ``"
        :head="head"
        :body="body"
        data-lane-panel
        :data-routines="group.key === `routines` || group.key === `settled` ? `` : undefined"
        @update:open="toggleFold(group.key)"
    >
        <template #head><ActiveGroupHead :group="group" :panel="rows" /></template>
        <div v-if="group.beside > 0 && !group.folded" class="col-span-full flex min-w-0 flex-col" data-fold-rows><slot name="beside" /></div>
        <slot />
    </Fold>
    <!-- With no card of its own (Attention holding only drafts, Finished only routines) it gives back the gap under it (AgentsView's
         `gap-6`), so the panel stands level with the other lanes' first card. -->
    <div v-else :class="[run, group.shown.length + group.beside === 0 ? `not-last:-mb-6` : ``]">
        <slot />
        <!-- Where the cards not drawn yet will stand. -->
        <div
            v-if="fill.rest(group.shown) > 0"
            :ref="fill.attachSpacer"
            data-lane-rest
            class="col-span-full shrink-0"
            :class="sheet ? `` : `-mt-4`"
            :style="{ height: `${fill.rest(group.shown)}px` }"
            aria-hidden="true"
        />
        <slot v-if="group.beside > 0" name="beside" />
    </div>
</template>
