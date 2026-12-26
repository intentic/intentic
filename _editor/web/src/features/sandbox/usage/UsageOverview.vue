<script setup lang="ts">
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { Card, formatCompact, formatElapsed, formatPercent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { phoneTextScale } from "../../../app/environments/phoneTextScale";
import { providerGroup, providerGroupLabel } from "../../../models/providers/providerCatalog";
import UsageColumnChart from "./UsageColumnChart.vue";
import {
    type DayWindow,
    deltaPercent,
    formatDelta,
    formatMeasure,
    measureOf,
    providerColor,
    providersIn,
    sessionsOf,
    type SpendBucket,
    totalsOf,
    type UsageMeasure,
    usageSeries,
    weekdayDayLabel,
} from "./usageChart";
import { monthlyAt, perTurn, spanDaysOf } from "./usageInsights";

// The first answer on the tab: how much, against what, from whom, and when. One figure leads, the window's total in
// the measure picked; the providers under it are the chart's legend and its split at once; the chart beside them is
// the same total over time. A column pointed at, focused or pressed turns the whole block to that period, figure,
// split and all, so a day is read at the size the total is, not from a tooltip. The row of figures under it stays on
// the window: what the work came to, in turns, time and sessions.

const t = useT();

const { current, previous, window, comparedTo, measure } = defineProps<{
    current: readonly UsageRollupRow[];
    // The equal window before this one; undefined for All time, which has nothing before it to compare.
    previous: readonly UsageRollupRow[] | undefined;
    window: DayWindow;
    // "vs previous 30 days", or undefined where there is no previous window.
    comparedTo: string | undefined;
    measure: UsageMeasure;
}>();

const totals = computed(() => totalsOf(current));
const previousTotals = computed(() => (previous === undefined ? undefined : totalsOf(previous)));
const providers = computed(() => providersIn(current, providerGroup));
const series = computed(() => usageSeries(current, window, providers.value, providerGroup, measure));

// the period read

const pointed = ref<number | undefined>(undefined);
const pinned = ref<number | undefined>(undefined);
// A filter, a range or a measure redraws the columns under the reader: what was pinned is another period by then.
watch([() => window.from, () => window.to, () => current, () => measure], () => {
    pointed.value = undefined;
    pinned.value = undefined;
});
const activeIndex = computed(() => pointed.value ?? pinned.value);
const active = computed<SpendBucket | undefined>(() => (activeIndex.value === undefined ? undefined : series.value[activeIndex.value]));

const periodName = (bucket: SpendBucket): string =>
    bucket.bucket === `day`
        ? weekdayDayLabel(bucket.start)
        : bucket.bucket === `week`
          ? t(`sandbox.usageOverview.weekOf`, { day: bucket.label })
          : bucket.label;

// the figure

const figure = computed(() => (active.value === undefined ? measureOf(totals.value, measure) : measureOf(active.value.totals, measure)));
// A floor, not a total, once a runtime that reports no cost is in it.
const floor = computed(() => measure === `cost` && !(active.value?.totals ?? totals.value).costKnown);
const figureLabel = computed(() =>
    active.value !== undefined
        ? periodName(active.value)
        : measure === `cost`
          ? t(`sandbox.usageOverview.apiCost`)
          : t(`sandbox.usageOverview.tokens`),
);

// The figure's width in ems, read off its characters, so its size follows its length: the column is 15rem wide beside
// the chart, and a six-digit cost has to fit it whole instead of ending in an ellipsis. Widths are Public Sans
// semibold, tabular and tracked tight (0.675em a digit, 0.275em a separator, 0.3em the half-size "≥"), rounded up.
const emsOf = (text: string, floored: boolean): number => {
    const narrow = text.replace(/[^.,\s]/gu, ``).length;
    return (text.length - narrow) * 0.69 + narrow * 0.29 + (floored ? 0.32 : 0);
};
const figureText = computed(() => formatMeasure(figure.value, measure));
// Sized for the widest figure the block can show (the window's total or any one period), not the one shown now: a
// size that followed the pointer would change the block's height under it, and move the chart the pointer is on.
const figureEms = computed(() =>
    Math.max(
        emsOf(formatMeasure(measureOf(totals.value, measure), measure), measure === `cost` && !totals.value.costKnown),
        ...series.value.map((bucket) =>
            emsOf(formatMeasure(measureOf(bucket.totals, measure), measure), measure === `cost` && !bucket.totals.costKnown),
        ),
    ),
);
// Over the phone's own font size, which is laid on top of whatever is asked for here.
const figureSize = computed(() => `min(3.25rem, ${(100 / (figureEms.value * phoneTextScale())).toFixed(2)}cqi)`);

const delta = computed(() => (previousTotals.value === undefined ? undefined : deltaPercent(figure.value, measureOf(previousTotals.value, measure))));
// Arrowed, never colour alone; up is `warning` where it costs money, `danger` stays for real breakage.
const deltaTone = (value: number | undefined, upIsCost: boolean): string =>
    value === undefined || value === 0 || !upIsCost ? `text-subtle` : value > 0 ? `text-warning` : `text-success`;

// the split, which is the chart's legend

const split = computed(() => {
    const whole = figure.value;
    return providers.value.map((key, index) => {
        const value =
            active.value === undefined
                ? measureOf(totalsOf(current.filter((row) => providerGroup(row.provider) === key)), measure)
                : (active.value.segments[index]?.value ?? 0);
        return { key, label: providerGroupLabel(key), value, share: whole === 0 ? 0 : (100 * value) / whole };
    });
});

// the figures under it

const time = (ms: number): string => formatElapsed(ms / 1000, { largest: `hours` });
const sessions = computed(() => sessionsOf(current, measure));
const spanDays = computed(() => spanDaysOf(current, window));
const perDay = computed(() => (spanDays.value === 0 ? undefined : measureOf(totals.value, measure) / spanDays.value));
const monthly = computed(() => monthlyAt(measureOf(totals.value, measure), spanDays.value));
const turnCost = computed(() => perTurn(totals.value, measure));
const previousTurnCost = computed(() => (previousTotals.value === undefined ? undefined : perTurn(previousTotals.value, measure)));

const facts = computed(() => {
    const before = previousTotals.value;
    return [
        {
            label: t(`sandbox.usageOverview.turns`),
            value: formatCompact(totals.value.turns),
            delta: before === undefined ? undefined : deltaPercent(totals.value.turns, before.turns),
            upIsCost: false,
        },
        {
            label: t(`sandbox.usageOverview.agentTime`),
            value: time(totals.value.durationMs),
            delta: before === undefined ? undefined : deltaPercent(totals.value.durationMs, before.durationMs),
            upIsCost: false,
        },
        {
            label: t(`sandbox.usageOverview.sessions`),
            value: formatCompact(sessions.value.count),
            note:
                sessions.value.median === undefined
                    ? undefined
                    : t(`sandbox.usageOverview.medianEach`, {
                          value: `${sessions.value.known ? `` : `≥ `}${formatMeasure(sessions.value.median, measure)}`,
                      }),
        },
        {
            label: t(`sandbox.usageOverview.perTurn`),
            value: turnCost.value === undefined ? `—` : formatMeasure(turnCost.value, measure),
            delta: turnCost.value === undefined ? undefined : deltaPercent(turnCost.value, previousTurnCost.value),
            upIsCost: true,
        },
        {
            label: t(`sandbox.usageOverview.perDay`),
            value: perDay.value === undefined ? `—` : formatMeasure(perDay.value, measure),
            note:
                monthly.value === undefined
                    ? undefined
                    : t(`sandbox.usageOverview.monthlyAtThisRate`, { value: formatMeasure(monthly.value, measure, { compact: true }) }),
        },
    ];
});

const pointAt = (index: number | undefined): void => {
    pointed.value = index;
};
const pin = (index: number | undefined): void => {
    pinned.value = index;
};
</script>

<template>
    <Card class="@container flex flex-col gap-6">
        <div class="grid gap-6 @3xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] @3xl:gap-8">
            <!-- The figure and its split: one column, read top-down, that becomes the pointed-at period's while one is. -->
            <div class="flex min-w-0 flex-col gap-4">
                <div class="flex min-w-0 flex-col gap-1.5">
                    <div class="flex min-h-5 items-center gap-1.5 text-xs text-muted">
                        <span class="truncate" :class="active !== undefined ? `font-medium text-content` : ``">{{ figureLabel }}</span>
                        <!-- The way back from a pinned period, where the period is named. -->
                        <button
                            v-if="pinned !== undefined"
                            type="button"
                            class="grid size-5 shrink-0 cursor-pointer place-items-center rounded-full text-subtle hover:bg-content/8 hover:text-content"
                            :aria-label="t(`sandbox.usageOverview.wholeRange`)"
                            v-tooltip.top="t(`sandbox.usageOverview.wholeRange`)"
                            @click="pin(undefined)"
                        >
                            <Icon name="times" class="text-2xs" />
                        </button>
                    </div>
                    <!-- Its own container, so the size is the column's width over the figure's length, up to 3.25rem. -->
                    <div class="@container/figure min-w-0">
                        <div
                            class="truncate font-semibold leading-none tracking-tight tabular-nums text-content"
                            :style="{ fontSize: figureSize }"
                        >
                            <span v-if="floor" class="mr-[0.1em] align-top text-[0.5em] font-medium text-muted">≥</span>{{ figureText }}
                        </div>
                    </div>
                    <!-- One line in every state (no wrap), and the note under it keeps its line while a period is read:
                         the block holds its height, so the chart never moves under the pointer reading it. -->
                    <div class="flex h-4 min-w-0 items-baseline gap-x-1.5 whitespace-nowrap text-2xs">
                        <template v-if="active !== undefined">
                            <span class="shrink-0 text-muted">{{
                                t(`sandbox.usageOverview.turnsCount`, { count: formatCompact(active.totals.turns) }, active.totals.turns)
                            }}</span>
                            <span v-if="active.totals.durationMs > 0" class="truncate text-subtle">· {{ time(active.totals.durationMs) }}</span>
                        </template>
                        <template v-else-if="formatDelta(delta) !== undefined">
                            <span class="shrink-0 tabular-nums" :class="deltaTone(delta, measure === `cost`)">{{ formatDelta(delta) }}</span>
                            <span class="truncate text-subtle">{{ comparedTo }}</span>
                        </template>
                        <span v-else class="truncate text-subtle">{{
                            comparedTo === undefined ? t(`sandbox.words.allTime`) : t(`sandbox.usageOverview.nothingBefore`)
                        }}</span>
                    </div>
                    <p v-if="measure === `cost`" class="text-2xs text-subtle" :class="active !== undefined ? `invisible` : ``">
                        {{ t(`sandbox.usageOverview.notBilled`) }}
                    </p>
                </div>

                <!-- The legend is the split: swatch, name, figure and share together, nothing carried by colour alone. -->
                <ul v-if="split.length > 1" class="flex flex-col gap-2">
                    <li v-for="part in split" :key="part.key" class="flex min-w-0 flex-col gap-1">
                        <div class="flex min-w-0 items-baseline gap-2 text-xs">
                            <span class="size-2 shrink-0 self-center rounded-2xs" :style="{ background: providerColor(part.key) }" />
                            <span class="min-w-0 flex-1 truncate text-content">{{ part.label }}</span>
                            <span class="tabular-nums text-content">{{ formatMeasure(part.value, measure) }}</span>
                            <span class="w-9 text-right tabular-nums text-subtle">{{ formatPercent(part.share, 0) }}</span>
                        </div>
                        <div class="ml-4 h-1 overflow-hidden rounded-full bg-content/6">
                            <div
                                class="ui-grow-x h-full rounded-full transition-[width] duration-200"
                                :style="{ width: `${part.share}%`, background: providerColor(part.key) }"
                            />
                        </div>
                    </li>
                </ul>
            </div>

            <UsageColumnChart :series :providers :measure :active="activeIndex" :pinned class="self-end" @point="pointAt" @pin="pin" />
        </div>

        <!-- What the window's work came to, in the units a reader plans in. Plain figures, no tiles: unrelated measures
             share no axis, and a box each would be five more frames on a card. -->
        <dl class="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-line-subtle pt-5 @md:grid-cols-3 @3xl:grid-cols-5">
            <div v-for="fact in facts" :key="fact.label" class="flex min-w-0 flex-col gap-1">
                <dt class="truncate text-2xs text-muted">{{ fact.label }}</dt>
                <dd class="truncate text-lg font-medium leading-none text-content">{{ fact.value }}</dd>
                <dd v-if="fact.note !== undefined" class="truncate text-2xs text-subtle">{{ fact.note }}</dd>
                <dd
                    v-else-if="formatDelta(fact.delta) !== undefined"
                    class="text-2xs tabular-nums"
                    :class="deltaTone(fact.delta, fact.upIsCost === true)"
                >
                    {{ formatDelta(fact.delta) }}
                </dd>
                <dd v-else class="h-4" aria-hidden="true" />
            </div>
        </dl>
    </Card>
</template>
