<script setup lang="ts">
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";
import { providerGroupLabel } from "../../../models/providers/providerCatalog";
import { formatMeasure, formatTick, niceMax, providerColor, type SpendBucket, type UsageMeasure } from "./usageChart";

// The measure over time as stacked columns, one per period, coloured by provider. Hand-rolled in HTML, not SVG or a
// library: percentage heights in a flex row are already responsive, and colours are theme-aware CSS variables.
//
// It has no legend and no tooltip of its own. The overview it sits in names the providers over it (each with its
// swatch and figure) and the average its dashed line draws, and a column pointed at, focused or pressed rewrites that
// overview to its own period: the readout is the hover layer, big enough to read without hunting for a 2px column.

const t = useT();

const {
    series,
    providers,
    measure = `cost`,
    average,
    active,
    pinned,
} = defineProps<{
    series: readonly SpendBucket[];
    // Series keys, not provider ids (locals folded into one).
    providers: readonly string[];
    measure?: UsageMeasure;
    // The level an even spread over the periods would draw, as a dashed line; undefined draws none.
    average?: number;
    // The column the overview is reading now (pointed at, or pinned), and the one pinned, if any.
    active?: number;
    pinned?: number;
}>();

const emit = defineEmits<{ point: [index: number | undefined]; pin: [index: number | undefined] }>();

const valueOf = (bucket: SpendBucket): number => bucket.segments.reduce((sum, segment) => sum + segment.value, 0);

// Axis top from the column's own total, never the stacked segments, for gridlines that read as round numbers.
const max = computed(() => niceMax(Math.max(0, ...series.map(valueOf))));

// Reversed (flex paints first child on top). A segment under a pixel or two of the plot is left to the readout: with the
// gap around it, it would be a dash floating over its column. The column keeps its whole height, and its largest part.
const SLIVER = 0.0075;
const stackOf = (bucket: SpendBucket): { key: string; value: number }[] => {
    const largest = Math.max(...bucket.segments.map((segment) => segment.value));
    return bucket.segments.filter((segment) => segment.value > 0 && (segment.value === largest || segment.value >= max.value * SLIVER)).toReversed();
};

const nameOf = (bucket: SpendBucket): string =>
    [
        `${bucket.label}: ${formatMeasure(valueOf(bucket), measure)}`,
        ...(providers.length > 1
            ? bucket.segments
                  .filter((segment) => segment.value > 0)
                  .map((segment) => `${providerGroupLabel(segment.key)} ${formatMeasure(segment.value, measure)}`)
            : []),
    ].join(`, `);

// Arrows walk the columns, Enter pins the one walked to, Escape lets go: the same readout a pointer gets, by keyboard.
const onKey = (event: KeyboardEvent): void => {
    const at = active ?? pinned;
    const last = series.length - 1;
    const next =
        event.key === `ArrowRight`
            ? Math.min(last, (at ?? -1) + 1)
            : event.key === `ArrowLeft`
              ? Math.max(0, (at ?? last + 1) - 1)
              : event.key === `Home`
                ? 0
                : event.key === `End`
                  ? last
                  : undefined;
    if (next !== undefined) {
        event.preventDefault();
        emit(`point`, next);
    } else if (event.key === `Enter` || event.key === ` `) {
        event.preventDefault();
        emit(`pin`, at === undefined || at === pinned ? undefined : at);
    } else if (event.key === `Escape`) {
        emit(`pin`, undefined);
        emit(`point`, undefined);
    }
};

// A week's columns are labelled each, under its own; more of them only at the ends, the middle and the quarters, the outer
// two kept inside the plot. A tick per column is unreadable, and the readout names the one pointed at. `wide` ones wait
// for a plot with room for them.
const FEW = 8;
const ticks = computed(() => {
    const last = series.length - 1;
    const few = series.length <= FEW;
    const at = few ? series.map((_, index) => index) : [0, 1, 2, 3, 4].map((quarter) => Math.floor((last * quarter) / 4));
    return at.map((index, position) => ({
        index,
        label: series[index]!.label,
        wide: position % 2 === 1,
        place: few || (index > 0 && index < last) ? `-translate-x-1/2` : index === 0 ? `left-0` : `right-0`,
        left: few || (index > 0 && index < last) ? `${((index + 0.5) / series.length) * 100}%` : undefined,
    }));
});
</script>

<template>
    <figure class="flex min-w-0 gap-2.5">
        <!-- The axis carries the values no column is directly labelled with. Rows of no height, so each figure is centred on
             its own gridline, and the column is as wide as its widest figure. -->
        <div class="flex h-44 shrink-0 flex-col justify-between text-2xs tabular-nums text-subtle @3xl:h-56">
            <span v-for="tick in [max, max / 2, 0]" :key="tick" class="flex h-0 items-center justify-end">{{ formatTick(tick, max, measure) }}</span>
        </div>

        <div class="flex min-w-0 flex-1 flex-col gap-2">
            <div
                class="relative h-44 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50 @3xl:h-56"
                tabindex="0"
                role="group"
                :aria-label="t(`sandbox.usageColumnChart.chartLabel`)"
                @keydown="onKey"
                @pointerleave="emit(`point`, undefined)"
                @blur="emit(`point`, undefined)"
            >
                <!-- Hairline, solid, one step off the surface: a grid is scaffolding, not data. -->
                <div v-for="tick in [0, 50, 100]" :key="tick" class="absolute inset-x-0 border-t border-line-subtle" :style="{ top: `${tick}%` }" />

                <div class="absolute inset-0 flex items-end gap-0.5">
                    <!-- Hit target is the whole band, not the mark: a $0.02 day is 1px tall and otherwise unpointable. -->
                    <div
                        v-for="(bucket, index) in series"
                        :key="bucket.start"
                        role="img"
                        :aria-label="nameOf(bucket)"
                        :aria-current="index === pinned ? `true` : undefined"
                        class="flex h-full min-w-0 flex-1 cursor-pointer items-end justify-center rounded-sm transition-[background-color,opacity] duration-150"
                        :class="[
                            index === active ? `bg-content/8` : `hover:bg-content/5`,
                            active !== undefined && index !== active ? `opacity-45` : ``,
                        ]"
                        @pointerenter="emit(`point`, index)"
                        @click="emit(`pin`, index === pinned ? undefined : index)"
                    >
                        <!-- Capped at 24px and centred in its band. Each rises from the axis a step after the one to its
                             left, so the periods fill in the order they are read; a filter that changes one moves it to
                             the new height rather than redrawing it (motion.css `ui-grow-y`). -->
                        <div
                            class="ui-grow-y flex w-full max-w-6 flex-col justify-end gap-0.5"
                            :style="{ height: `${(valueOf(bucket) / max) * 100}%`, '--ui-grow-i': index }"
                        >
                            <div
                                v-for="(segment, segmentIndex) in stackOf(bucket)"
                                :key="segment.key"
                                class="min-h-px w-full"
                                :class="segmentIndex === 0 ? `rounded-t-xs` : ``"
                                :style="{ flex: `${(100 * segment.value) / valueOf(bucket)} 1 0px`, background: providerColor(segment.key) }"
                            />
                        </div>
                    </div>
                </div>

                <!-- What an even spread over the window would draw: dashed, in the secondary ink. Its figure is the overview's,
                     which wears the same dashes, so no label lies over the columns. -->
                <div
                    v-if="average !== undefined"
                    class="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted"
                    :style="{ bottom: `${(average / max) * 100}%` }"
                />
            </div>

            <div v-if="ticks.length > 0" class="relative h-4 text-2xs text-subtle">
                <span
                    v-for="tick in ticks"
                    :key="tick.index"
                    class="absolute top-0 whitespace-nowrap"
                    :class="[tick.place, tick.wide ? `hidden @xl:inline` : ``]"
                    :style="{ left: tick.left }"
                    >{{ tick.label }}</span
                >
            </div>
        </div>
    </figure>
</template>
