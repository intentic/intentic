<!-- A ranked horizontal bar figure for one measure across named things (package sizes, churn, costs); horizontal because the labels are long. -->

<script setup lang="ts">
import { computed } from "vue";
import { formatCount, formatFixed } from "../../lib/format.js";
import type { BarItem } from "./barChart.js";
import { seriesColor } from "./seriesAccent.js";

// `grow`: the bars extend from their baseline as the chart is drawn, top to bottom, and glide to a new value (motion.css
// `ui-grow-x`). For a chart that is the point of its page (the usage view's costs); a figure standing in a document
// leaves it off and is simply there.
const { items, title, labelWidth = 9, grow = false } = defineProps<{ items: readonly BarItem[]; title?: string; labelWidth?: number; grow?: boolean }>();

// Non-finite or negative measurements draw no bar rather than emitting an invalid negative width that stretches full-track.
const magnitude = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);
// `|| 1` so an all-zero set divides by one and draws nothing, rather than dividing by zero and drawing NaN.
const max = computed(() => Math.max(...items.map((item) => magnitude(item.value)), 0) || 1);
const percent = (value: number): number => (magnitude(value) / max.value) * 100;

// The authored tip label, else the number thousands-separated: a bare 18400 in a document about code is read
// slower than 18,400, and the author only writes `display` when the raw number is not the point. Separators are the
// app's language's, not the browser's; a fraction keeps the decimals it was written with, up to three.
const tip = (item: BarItem): string => {
    if (item.display !== undefined) {
        return item.display;
    }
    const decimals = Math.min(3, (String(item.value).split(`.`)[1] ?? ``).length);
    return decimals === 0 ? formatCount(item.value) : formatFixed(item.value, decimals);
};
</script>

<template>
    <!-- The vertical margin belongs to a figure standing in PROSE. -->
    <figure class="flex flex-col gap-2" :class="title !== undefined ? `my-4` : ``">
        <!-- The title names what is plotted, which is what lets a single-series figure skip a legend box. -->
        <figcaption v-if="title !== undefined" class="text-xs font-medium text-content">{{ title }}</figcaption>
        <!-- One shared grid so every row shares the same value track and bar widths stay strictly proportional. -->
        <ul class="grid items-center gap-x-3 gap-y-2.5" :style="{ gridTemplateColumns: `minmax(0,${labelWidth}rem) 1fr auto` }">
            <li v-for="(item, index) in items" :key="item.key ?? item.label" class="col-span-3 grid grid-cols-subgrid items-center">
                <!-- Text wears text tokens, never the series colour: the bar beside it carries identity. -->
                <span
                    v-tooltip.top.overflow="item.label"
                    class="truncate text-xs"
                    :class="item.muted === true ? `italic text-muted` : `text-content`"
                    >{{ item.label }}</span
                >
                <!-- 10px thick, 4px rounded data-end, square at the baseline it grows from. The bar is the grid item: its
                     width is a share of the middle column, and its own min-width keeps that column free to shrink. -->
                <div
                    class="h-2.5 rounded-r-xs"
                    :class="[{ 'ui-grow-x': grow }, percent(item.value) > 0 ? `min-w-px` : ``]"
                    :style="{ width: `${percent(item.value)}%`, background: seriesColor(item.accent), '--ui-grow-i': index }"
                />
                <!-- tabular-nums here and NOT on a stat tile's value: this is a column of numbers that must align vertically. -->
                <span class="justify-self-end text-2xs tabular-nums text-muted">{{ tip(item) }}</span>
            </li>
        </ul>
    </figure>
</template>
