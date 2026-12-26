<!-- One run of a lane's cards (laneGroups.ts), the cards being its slot. The lane's own order lies straight in it; every
     other group (Up next, Drafts, Finished's routines) is ONE PANEL holding its name and its cards as rows (`ground-rows`,
     styles.css), so what belongs to it is said by what it stands on. Until 2026-12-26 a name on a hairline as wide as the
     lane parted Active's groups, one more edge between cards that are all edges. On a mini or tile board, whose cards are
     slimmer than a row, the name stands over them instead. -->
<script setup lang="ts">
import ActiveGroupHead from "./ActiveGroupHead.vue";
import type { useLaneFill } from "./view/laneFill";
import type { LaneGroup } from "./view/laneGroups";

defineProps<{
    group: LaneGroup;
    // The board has the width for rows (AgentCard `row`), and so for the panel they rest on.
    rows: boolean;
    // The lane spans the board in two columns of cards (boardGrid's ledger), and a panel's rows with it.
    spans: boolean;
    // Finished's alone: how much of its own order is drawn yet (laneFill.ts). Read here, so a step redraws this block, not the board.
    fill?: Pick<ReturnType<typeof useLaneFill>, `rest` | `attachSpacer`>;
}>();

const PANEL = `ground-rows board-plate rounded-2xl border border-line bg-card/70 p-1 backdrop-blur-xl backdrop-saturate-150`;
</script>

<template>
    <!-- `data-lane-panel` moves as one (laneMotion.ts); `data-routines` is what Finished's corner fit keeps clear (cornerCut.ts). -->
    <div
        v-if="group.headed"
        class="col-span-full flex flex-col"
        :class="rows ? PANEL : `gap-2.5`"
        data-lane-panel
        :data-routines="group.key === `routines` ? `` : undefined"
    >
        <ActiveGroupHead :group="group" :panel="rows" />
        <div v-if="group.shown.length > 0" :class="[rows ? `gap-px` : `gap-4.5`, spans ? `grid grid-cols-2 items-start` : `flex flex-col`]">
            <slot />
        </div>
    </div>
    <template v-else>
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
