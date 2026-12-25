<!-- One measure over an ordered run of places (days, versions), a line for each thing measured. The value under the pointer,
     or under the arrow keys, is read off beside the plot's crosshair. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { figureNumber } from "./figureNumber.js";
import { labelledPlaces, leftOf, linePath, lineScale, type LineSeries, topOf } from "./lineChart.js";
import { seriesColor } from "./seriesAccent.js";
import { FIGURE_ACCENTS } from "../../markdown/figures.js";

const { x, series, title, unit = `` } = defineProps<{ x: readonly string[]; series: readonly LineSeries[]; title?: string; unit?: string }>();

const scale = computed(() => lineScale(series.flatMap(({ values }) => values.filter((value) => value !== null))));
const said = (value: number | null | undefined): string => (value === null || value === undefined ? `–` : `${figureNumber(value)}${unit}`);
const lines = computed(() =>
    series.map(({ name, values }, index) => ({
        name,
        values,
        colour: seriesColor(FIGURE_ACCENTS[index]),
        path: linePath(values, scale.value),
        last: values.findLast((value) => value !== null),
    })),
);
const widest = computed(() => scale.value.ticks.map(said).reduce((longest, tick) => (tick.length > longest.length ? tick : longest), ``));

const at = ref<number>();
const point = (event: PointerEvent & { readonly currentTarget: EventTarget | null }): void => {
    if (event.currentTarget instanceof HTMLElement) {
        const box = event.currentTarget.getBoundingClientRect();
        at.value = Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * (x.length - 1));
    }
};
const STEPS: Readonly<Record<string, (from: number) => number>> = {
    ArrowLeft: (from) => from - 1,
    ArrowRight: (from) => from + 1,
    Home: () => 0,
    End: () => x.length - 1,
};
const step = (event: KeyboardEvent): void => {
    const to = STEPS[event.key];
    if (to !== undefined) {
        event.preventDefault();
        at.value = Math.min(x.length - 1, Math.max(0, to(at.value ?? (event.key === `ArrowLeft` ? x.length : -1))));
    }
};
const here = computed(() => (at.value === undefined ? undefined : { at: at.value, left: leftOf(at.value, x.length), name: x[at.value] ?? `` }));
const labels = computed(() => labelledPlaces(x).map((index) => ({ index, name: x[index] ?? ``, left: leftOf(index, x.length) })));
</script>

<template>
    <figure class="flex min-w-0 flex-col gap-2">
        <figcaption v-if="title !== undefined" class="text-xs font-medium text-content">{{ title }}</figcaption>
        <!-- Which line is which, with where each one ended: a single line is named by the title. -->
        <ul v-if="lines.length > 1" class="flex flex-wrap gap-x-4 gap-y-1 text-2xs">
            <li v-for="line in lines" :key="line.name" class="flex items-center gap-1.5">
                <span class="h-0.5 w-3 rounded-full" :style="{ background: line.colour }"></span>
                <span class="text-muted">{{ line.name }}</span>
                <span class="tabular-nums text-content">{{ said(line.last) }}</span>
            </li>
        </ul>
        <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-2xs tabular-nums text-subtle">
            <div class="relative" aria-hidden="true">
                <span class="invisible">{{ widest }}</span>
                <span v-for="tick in scale.ticks" :key="tick" class="absolute right-0 -translate-y-1/2" :style="{ top: `${topOf(tick, scale)}%` }">{{
                    said(tick)
                }}</span>
            </div>
            <div
                class="relative h-44 rounded-xs outline-offset-4"
                role="img"
                tabindex="0"
                :aria-label="[title, ...lines.map((line) => `${line.name}: ${said(line.last)}`)].filter(Boolean).join(`. `)"
                @pointermove="point"
                @pointerdown="point"
                @pointerleave="at = undefined"
                @blur="at = undefined"
                @keydown="step"
            >
                <span
                    v-for="tick in scale.ticks"
                    :key="tick"
                    class="absolute inset-x-0 border-t border-line-subtle"
                    :style="{ top: `${topOf(tick, scale)}%` }"
                ></span>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="absolute inset-0 size-full overflow-visible" aria-hidden="true">
                    <path
                        v-for="line in lines"
                        :key="line.name"
                        :d="line.path"
                        fill="none"
                        :stroke="line.colour"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        vector-effect="non-scaling-stroke"
                    />
                </svg>
                <template v-if="here !== undefined">
                    <span class="pointer-events-none absolute inset-y-0 border-l border-line-strong" :style="{ left: `${here.left}%` }"></span>
                    <template v-for="line in lines" :key="line.name">
                        <span
                            v-if="line.values[here.at] !== null && line.values[here.at] !== undefined"
                            class="pointer-events-none absolute size-2 -translate-1/2 rounded-full ring-2 ring-canvas"
                            :style="{ left: `${here.left}%`, top: `${topOf(line.values[here.at]!, scale)}%`, background: line.colour }"
                        ></span>
                    </template>
                    <div
                        class="pointer-events-none absolute top-0 z-10 flex min-w-24 flex-col gap-1 rounded-md border border-line bg-overlay px-2 py-1.5 shadow-md"
                        :style="here.left > 50 ? { right: `calc(${100 - here.left}% + 0.5rem)` } : { left: `calc(${here.left}% + 0.5rem)` }"
                        role="status"
                    >
                        <span class="text-muted">{{ here.name }}</span>
                        <span v-for="line in lines" :key="line.name" class="flex items-center gap-1.5 whitespace-nowrap text-content">
                            <span class="h-0.5 w-3 rounded-full" :style="{ background: line.colour }"></span>
                            <span v-if="lines.length > 1" class="flex-1 text-muted">{{ line.name }}</span>
                            {{ said(line.values[here.at]) }}
                        </span>
                    </div>
                </template>
            </div>
            <div class="relative col-start-2 mt-1.5 h-4" aria-hidden="true">
                <span
                    v-for="{ index, name, left } in labels"
                    :key="index"
                    class="absolute whitespace-nowrap"
                    :class="index === 0 ? `` : index === x.length - 1 ? `-translate-x-full` : `-translate-x-1/2`"
                    :style="{ left: `${left}%` }"
                    >{{ name }}</span
                >
            </div>
        </div>
    </figure>
</template>
