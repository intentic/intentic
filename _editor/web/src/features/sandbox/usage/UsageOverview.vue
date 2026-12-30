<script setup lang="ts">
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { Card, formatCompact, formatElapsed, formatMoney, formatPercent } from "@intentic/ui";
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
import { MONTH_DAYS, monthlyAt, perTurn, spanDaysOf } from "./usageInsights";

// The first answer on the tab: how much, against what, for how much work, from whom, and when. One figure leads, the
// window's total in the measure picked, with what the work came to (turns, time, sessions) on the same band where there
// is room; the chart under it, over the card's whole width, is that total over time, and the line of providers between
// them is its legend and its split at once. A column pointed at, focused or pressed turns the band and the legend to that
// period, so a day is read at the size the total is, not from a tooltip. Each number is said once: the average is the
// figure that wears the chart's dashes, not a label on the line too.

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

// What the figures are read off: the period pointed at, else the whole window.
const scope = computed(() => active.value?.totals ?? totals.value);
const figure = computed(() => measureOf(scope.value, measure));
// A floor, not a total, once a runtime that reports no cost is in it.
const floor = computed(() => measure === `cost` && !scope.value.costKnown);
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

// A period pointed at, as a part of the window: the one thing the chart's own heights do not say.
const shareOfRange = computed(() => {
    const whole = measureOf(totals.value, measure);
    return whole === 0 ? 0 : (100 * figure.value) / whole;
});
const delta = computed(() => (previousTotals.value === undefined ? undefined : deltaPercent(figure.value, measureOf(previousTotals.value, measure))));
// Arrowed, never colour alone; up is `warning` where it costs money, `danger` stays for real breakage.
const deltaTone = (value: number | undefined, upIsCost: boolean): string =>
    value === undefined || value === 0 || !upIsCost ? `text-subtle` : value > 0 ? `text-warning` : `text-success`;

// the split, which is the chart's legend

// The providers with something in the chart to name, dearest first: one with nothing in the window draws no column, and
// the filter above still lists it. Ranked by the window and never by the period pointed at, so nothing changes place
// under the pointer; `widest` is the longest figure each will show, whose room it keeps for the same reason.
const legend = computed(() =>
    providers.value
        .map((key, index) => {
            const values = series.value.map((bucket) => bucket.segments[index]?.value ?? 0);
            const total = values.reduce((sum, value) => sum + value, 0);
            const widest = [total, ...values]
                .map((value) => formatMeasure(value, measure))
                .reduce((longest, text) => (text.length > longest.length ? text : longest));
            return { key, index, total, label: providerGroupLabel(key), widest };
        })
        .filter((part) => part.total > 0)
        .toSorted((left, right) => right.total - left.total),
);
const split = computed(() =>
    legend.value.map((part) => ({ ...part, value: active.value === undefined ? part.total : (active.value.segments[part.index]?.value ?? 0) })),
);

// the average, which the chart draws as its dashed line

// The level an even spread over the window would draw, idle days counted: a rate by the day, so a first week or month
// the window only holds a part of does not pull it down.
const BUCKET_DAYS = { day: 1, week: 7, month: MONTH_DAYS } as const;
const spanDays = computed(() => spanDaysOf(current, window));
const bucket = computed(() => series.value[0]?.bucket ?? `day`);
const average = computed(() =>
    spanDays.value === 0 ? undefined : (measureOf(totals.value, measure) / spanDays.value) * BUCKET_DAYS[bucket.value],
);
// With a column or two there is no spread for a level to sum up.
const averageLine = computed(() => (series.value.length > 2 && average.value !== undefined && average.value > 0 ? average.value : undefined));
const averageLabel = computed(() =>
    bucket.value === `day`
        ? t(`sandbox.usageOverview.perDay`)
        : bucket.value === `week`
          ? t(`sandbox.usageOverview.perWeek`)
          : t(`sandbox.usageOverview.perMonth`),
);
// The rate stated per month, left out where the figure or the average already is about a month's.
const monthly = computed(() =>
    bucket.value === `month` || Math.abs(spanDays.value - MONTH_DAYS) < 3 ? undefined : monthlyAt(measureOf(totals.value, measure), spanDays.value),
);

// the figures beside it

// An average is a level, not a bill: from a hundred dollars its cents say nothing.
const formatLevel = (value: number): string =>
    measure === `cost` && value >= 100 ? formatMoney(value, { compact: true, whole: true }) : formatMeasure(value, measure);
// From a hundred hours the minutes say nothing: "1,913h".
const HOUR_MS = 3_600_000;
const time = (ms: number): string => formatElapsed((ms >= 100 * HOUR_MS ? ms - (ms % HOUR_MS) : ms) / 1000, { largest: `hours` });
const sessions = computed(() => sessionsOf(active.value?.rows ?? current, measure));
const turnCost = computed(() => perTurn(scope.value, measure));

interface Fact {
    readonly label: string;
    readonly value: string;
    readonly note?: string;
    /** Against the previous window; undefined for a period pointed at, which has no such baseline. */
    readonly delta?: number;
    readonly upIsCost?: true;
    /** Names the chart's dashed line, so it wears its dashes. */
    readonly line?: boolean;
}

const facts = computed((): Fact[] => {
    const before = active.value === undefined ? previousTotals.value : undefined;
    const against = (now: number | undefined, then: number | undefined): number | undefined => (now === undefined ? undefined : deltaPercent(now, then));
    return [
        { label: t(`sandbox.usageOverview.turns`), value: formatCompact(scope.value.turns), delta: against(scope.value.turns, before?.turns) },
        { label: t(`sandbox.usageOverview.agentTime`), value: time(scope.value.durationMs), delta: against(scope.value.durationMs, before?.durationMs) },
        {
            label: t(`sandbox.usageOverview.sessions`),
            value: formatCompact(sessions.value.count),
            note:
                sessions.value.median === undefined
                    ? undefined
                    : t(`sandbox.usageOverview.median`, {
                          value: `${sessions.value.known ? `` : `≥ `}${formatLevel(sessions.value.median)}`,
                      }),
        },
        {
            label: t(`sandbox.usageOverview.perTurn`),
            value: turnCost.value === undefined ? `—` : formatMeasure(turnCost.value, measure),
            delta: against(turnCost.value, before === undefined ? undefined : perTurn(before, measure)),
            upIsCost: true,
        },
        {
            label: averageLabel.value,
            value: average.value === undefined ? `—` : formatLevel(average.value),
            note:
                monthly.value === undefined
                    ? undefined
                    : t(`sandbox.usageOverview.monthlyAtThisRate`, { value: formatLevel(monthly.value) }),
            line: averageLine.value !== undefined,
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
        <!-- The band: the figure, and beside it, on the same foot, what the work came to. Under the chart instead on a narrow
             card, where the chart is the next thing to read (`order-last`). -->
        <div class="contents @min-[40rem]:grid @min-[40rem]:grid-cols-[minmax(0,2fr)_minmax(0,5fr)] @min-[40rem]:items-end @min-[40rem]:gap-x-6 @3xl:gap-x-8">
            <div class="flex min-w-0 flex-col gap-1.5">
                <div class="flex min-h-5 items-center gap-1.5 text-xs whitespace-nowrap text-muted">
                    <span class="shrink-0" :class="active !== undefined ? `font-medium text-content` : ``">{{ figureLabel }}</span>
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
                    <span v-if="measure === `cost` && active === undefined" class="text-2xs text-subtle">{{ t(`sandbox.usageOverview.notBilled`) }}</span>
                </div>
                <!-- Its own container, so the size is the column's width over the figure's length, up to 3.25rem. -->
                <div class="@container/figure min-w-0">
                    <div class="truncate font-semibold leading-none tracking-tight tabular-nums text-content" :style="{ fontSize: figureSize }">
                        <span v-if="floor" class="mr-[0.1em] align-top text-[0.5em] font-medium text-muted">≥</span>{{ figureText }}
                    </div>
                </div>
                <!-- One line in every state (no wrap): the band holds its height, so the chart never moves under the pointer
                     reading it. -->
                <div class="flex h-4 min-w-0 items-baseline gap-x-1.5 whitespace-nowrap text-2xs">
                    <span v-if="active !== undefined" class="truncate tabular-nums text-subtle">{{
                        t(`sandbox.usageOverview.ofRange`, { share: formatPercent(shareOfRange, shareOfRange === 0 ? 0 : undefined) })
                    }}</span>
                    <template v-else-if="formatDelta(delta) !== undefined">
                        <span class="shrink-0 tabular-nums" :class="deltaTone(delta, measure === `cost`)">{{ formatDelta(delta) }}</span>
                        <span class="truncate text-subtle">{{ comparedTo }}</span>
                    </template>
                    <span v-else class="truncate text-subtle">{{
                        comparedTo === undefined ? t(`sandbox.words.allTime`) : t(`sandbox.usageOverview.nothingBefore`)
                    }}</span>
                </div>
            </div>

            <!-- Plain figures, no tiles: unrelated measures share no axis, and a box each would be five more frames on a card.
                 Columns by what each has to hold, the median and the monthly rate the most, and never less than its own words:
                 "780 USD" is half as wide again as "$780". -->
            <dl
                class="order-last grid grid-cols-[minmax(max-content,8fr)_minmax(max-content,9fr)_minmax(max-content,10fr)] gap-x-3 gap-y-4 border-t border-line-subtle pt-5 @lg:grid-cols-[minmax(max-content,9fr)_minmax(max-content,9fr)_minmax(max-content,11fr)_minmax(max-content,8fr)_minmax(max-content,12fr)] @min-[40rem]:order-none @min-[40rem]:border-0 @min-[40rem]:pt-0"
            >
                <div v-for="fact in facts" :key="fact.label" class="flex min-w-0 flex-col gap-1 last:col-span-2 @lg:last:col-span-1">
                    <dt class="flex min-w-0 items-center gap-1.5 text-2xs text-muted">
                        <span v-if="fact.line === true" class="w-3.5 shrink-0 border-t border-dashed border-muted" aria-hidden="true" />
                        <span class="truncate">{{ fact.label }}</span>
                    </dt>
                    <dd class="truncate text-lg font-medium leading-none text-content @3xl:text-xl">{{ fact.value }}</dd>
                    <dd v-if="fact.note !== undefined" class="h-4 truncate text-2xs text-subtle">{{ fact.note }}</dd>
                    <dd
                        v-else-if="formatDelta(fact.delta) !== undefined"
                        class="h-4 text-2xs tabular-nums"
                        :class="deltaTone(fact.delta, fact.upIsCost === true)"
                    >
                        {{ formatDelta(fact.delta) }}
                    </dd>
                    <dd v-else class="h-4" aria-hidden="true" />
                </div>
            </dl>
        </div>

        <div class="flex min-w-0 flex-col gap-5">
            <!-- The legend is the split: swatch, name and figure together, nothing carried by colour alone. One line where it
                 fits, each figure in the room its widest needs, so reading a day moves none of them; columns on a narrow card,
                 where a wrapped line would leave the figures ragged. -->
            <ul v-if="split.length > 1" class="grid gap-x-6 gap-y-1.5 text-xs @sm:grid-cols-2 @lg:flex @lg:flex-wrap">
                <li
                    v-for="part in split"
                    :key="part.key"
                    class="flex min-w-0 items-center gap-2 transition-opacity"
                    :class="part.value === 0 ? `opacity-45` : ``"
                >
                    <span class="size-2 shrink-0 rounded-2xs" :style="{ background: providerColor(part.key) }" />
                    <span class="min-w-0 flex-1 truncate text-muted">{{ part.label }}</span>
                    <span class="grid text-right tabular-nums text-content @lg:text-left">
                        <span class="invisible col-start-1 row-start-1" aria-hidden="true">{{ part.widest }}</span>
                        <span class="col-start-1 row-start-1">{{ formatMeasure(part.value, measure) }}</span>
                    </span>
                </li>
            </ul>

            <UsageColumnChart :series :providers :measure :average="averageLine" :active="activeIndex" :pinned @point="pointAt" @pin="pin" />
        </div>
    </Card>
</template>
