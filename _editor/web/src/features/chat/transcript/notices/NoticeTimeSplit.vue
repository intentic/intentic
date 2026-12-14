<script setup lang="ts">
import { formatElapsed } from "@intentic/ui";
import { formatPercent } from "@intentic/ui/format";
import { computed } from "vue";
import { type TimeSpent, timeSlicesOf } from "../../../../models/conversations/transcript/turnTimeSplit";
import { sliceFill, sliceMeaning, sliceName } from "./noticeTimeLook";

/* WHERE A TURN'S TIME WENT, opened from the bar on its receipt's line (NoticeReceipt): one row per part that held the
   turn, largest first, its swatch in the column's mark box, then its name, what it is in a few words, how long, and its
   share. The parts under a twentieth of the turn are one "Other" row naming them (turnTimeSplit.ts). */

const props = defineProps<{ time: TimeSpent }>();

const rows = computed(() =>
    timeSlicesOf(props.time).map((slice) => ({
        part: slice.part,
        fill: sliceFill(slice),
        name: sliceName(slice),
        meaning: sliceMeaning(slice),
        took: formatElapsed(slice.ms / 1000),
        // Whole percents, never 0: a part on this list took some of the turn.
        share: formatPercent(Math.max(1, Math.round(slice.share * 100)), 0),
    })),
);
</script>

<template>
    <div class="grid auto-rows-[1.5rem] grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 pb-1 text-2xs" data-notice-time-split>
        <template v-for="row in rows" :key="row.part">
            <span class="chat-mark" aria-hidden="true"><span class="size-2 rounded-xs" :class="row.fill" /></span>
            <span class="text-content" :data-notice-time-part="row.part">{{ row.name }}</span>
            <span v-tooltip.overflow="row.meaning" class="min-w-0 truncate text-subtle">{{ row.meaning }}</span>
            <span class="text-right text-muted tabular-nums">{{ row.took }}</span>
            <span class="min-w-8 text-right text-subtle tabular-nums">{{ row.share }}</span>
        </template>
    </div>
</template>
