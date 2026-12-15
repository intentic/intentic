<script setup lang="ts">
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";
import { providerGroupLabel } from "../../../models/providers/providerCatalog";
import { formatMeasure, niceMax, providerColor, type SpendBucket, type UsageMeasure } from "./usageChart";

// The measure over time as stacked columns, one per period, coloured by provider. Hand-rolled in HTML, not SVG or a
// library: percentage heights in a flex row are already responsive, and colours are theme-aware CSS variables.
//
// It has no legend and no tooltip of its own. The overview it sits in names the providers beside it (each with its
// swatch and figure), and a column pointed at, focused or pressed rewrites that overview to its own period: the
// readout is the hover layer, big enough to read without hunting for a 2px column.

const t = useT();

const {
    series,
    providers,
    measure = `cost`,
    active,
    pinned,
} = defineProps<{
    series: readonly SpendBucket[];
    // Series keys, not provider ids (locals folded into one).
    providers: readonly string[];
    measure?: UsageMeasure;
    // The column the overview is reading now (pointed at, or pinned), and the one pinned, if any.
    active?: number;
    pinned?: number;
}>();

const emit = defineEmits<{ point: [index: number | undefined]; pin: [index: number | undefined] }>();

const valueOf = (bucket: SpendBucket): number => bucket.segments.reduce((sum, segment) => sum + segment.value, 0);

// Axis top from the column's own total, never the stacked segments, for gridlines that read as round numbers.
const max = computed(() => niceMax(Math.max(0, ...series.map(valueOf))));

// Every period counted, idle ones too: the level an even spread over the window would draw.
const average = computed(() => (series.length === 0 ? 0 : series.reduce((sum, bucket) => sum + valueOf(bucket), 0) / series.length));
const showAverage = computed(() => series.length > 2 && average.value > 0);

// Reversed (flex paints first child on top); zero segments dropped here so an idle provider adds no gap.
const stackOf = (bucket: SpendBucket): { key: string; value: number }[] => bucket.segments.filter((segment) => segment.value > 0).toReversed();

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

// Only the ends and the middle are labelled; a tick per column is unreadable, and the readout names the one pointed at.
const ticks = computed(() => {
    if (series.length === 0) {
        return [];
    }
    const middle = Math.floor((series.length - 1) / 2);
    return [...new Set([0, middle, series.length - 1])].map((index) => ({ index, label: series[index]!.label }));
});

const PLOT_HEIGHT = `11rem`;
</script>

<template>
    <figure class="flex min-w-0 flex-col gap-2">
        <div class="flex gap-2">
            <!-- The axis carries the values no column is directly labelled with. -->
            <div class="flex w-11 shrink-0 flex-col justify-between text-right text-2xs tabular-nums text-subtle" :style="{ height: PLOT_HEIGHT }">
                <span class="-translate-y-1/2">{{ formatMeasure(max, measure, { compact: true }) }}</span>
                <span class="-translate-y-1/2">{{ formatMeasure(max / 2, measure, { compact: true }) }}</span>
                <span class="-translate-y-1/2">{{ formatMeasure(0, measure, { compact: true }) }}</span>
            </div>

            <div
                class="relative min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50"
                :style="{ height: PLOT_HEIGHT }"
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
                                :style="{ height: `${(segment.value / valueOf(bucket)) * 100}%`, background: providerColor(segment.key) }"
                            />
                        </div>
                    </div>
                </div>

                <!-- What an even spread over the window would draw: dashed, in the secondary ink, named at its end. -->
                <div
                    v-if="showAverage"
                    class="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted"
                    :style="{ bottom: `${(average / max) * 100}%` }"
                >
                    <span class="absolute right-0 bottom-0.5 rounded-xs bg-card/85 px-1 text-2xs leading-tight text-muted tabular-nums">
                        {{ t(`sandbox.usageColumnChart.average`, { value: formatMeasure(average, measure, { compact: true }) }) }}
                    </span>
                </div>
            </div>
        </div>

        <div v-if="ticks.length > 0" class="relative ml-13 h-4 text-2xs text-subtle">
            <span
                v-for="(tick, position) in ticks"
                :key="tick.index"
                class="absolute top-0 whitespace-nowrap"
                :class="position === 0 ? `left-0` : position === ticks.length - 1 ? `right-0` : `-translate-x-1/2`"
                :style="position === 0 || position === ticks.length - 1 ? {} : { left: `${((tick.index + 0.5) / series.length) * 100}%` }"
                >{{ tick.label }}</span
            >
        </div>
    </figure>
</template>
