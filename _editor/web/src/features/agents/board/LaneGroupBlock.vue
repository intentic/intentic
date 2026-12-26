<!-- One run of a lane's cards under its head (laneGroups.ts), the cards being its slot. A group lies straight in the lane,
     save Finished's routines, which stand at its foot as one block (`data-routines`, whose height Finished's corner fit keeps
     clear: cornerFit.ts): their head, then the one frosted plate their rows rest on (`ground-rows`, styles.css), as Usage
     left stands in the corner under it (Agents.vue). -->
<script setup lang="ts">
import ActiveGroupHead from "./ActiveGroupHead.vue";
import type { useLaneFill } from "./view/laneFill";
import type { LaneGroup } from "./view/laneGroups";

defineProps<{
    group: LaneGroup;
    // The lane's first group, under the lane's header rather than under another group's cards.
    first: boolean;
    // The routines are rows (AgentCard `row`), on their plate; a mini or tile board draws them as the lane's own cards.
    rows: boolean;
    // The lane spans the board in two columns of cards (boardGrid's ledger), and the plate's rows with it.
    spans: boolean;
    // Finished's alone: how much of its own order is drawn yet (laneFill.ts). Read here, so a step redraws this block, not the board.
    fill?: Pick<ReturnType<typeof useLaneFill>, `rest` | `attachSpacer`>;
}>();

const PLATE = `ground-rows board-plate gap-px rounded-2xl border border-line bg-card/70 p-1 backdrop-blur-xl backdrop-saturate-150`;
</script>

<template>
    <!-- Their head is never sunk into the gap above it (`first`): a section of its own at the lane's foot, and the cards over
         it may all be cut for the corner, leaving nothing above it but the lane's header to sink into. -->
    <div v-if="group.key === `routines`" class="col-span-full flex flex-col gap-4.5" data-routines>
        <ActiveGroupHead :group="group" first />
        <div v-if="group.shown.length > 0" :class="rows ? [PLATE, spans ? `grid grid-cols-2` : `flex flex-col`] : `contents`">
            <slot />
        </div>
    </div>
    <template v-else>
        <ActiveGroupHead v-if="group.headed" :group="group" :first="first" class="col-span-full" />
        <slot />
        <!-- Where the cards not drawn yet will stand. -->
        <div
            v-if="fill !== undefined && fill.rest(group.shown) > 0"
            :ref="fill.attachSpacer"
            data-lane-rest
            class="col-span-full -mt-4.5 shrink-0"
            :style="{ height: `${fill.rest(group.shown)}px` }"
            aria-hidden="true"
        />
    </template>
</template>
