<script setup lang="ts">
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { Card, Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type DayWindow, formatMeasure, type UsageMeasure, weekdayDayLabel, weekdayName } from "./usageChart";
import { type ActivityCell, type ActivityLevel, activityFacts, activityGrid } from "./usageInsights";

// When the work happened: a calendar of the window, a week to a column and Monday on top, each day as dark as its
// share of the busiest one, and beside it the few facts a calendar is read for (how many days ran, the streak, the
// day and the weekday that carried the most). Days, not hours: the ledger keeps a day as its finest grain.

const t = useT();

const { current, window, measure } = defineProps<{ current: readonly UsageRollupRow[]; window: DayWindow; measure: UsageMeasure }>();

const grid = computed(() => activityGrid(current, window, measure));
const facts = computed(() => activityFacts(current, window, measure));

// One hue, light to dark: the house's own, since the map is of all the work and no provider's.
const SHADE = { 1: `22%`, 2: `45%`, 3: `70%`, 4: `100%` } as const satisfies Record<Exclude<ActivityLevel, 0>, string>;
const shade = (level: ActivityLevel): { background?: string } =>
    level === 0 ? {} : { background: `color-mix(in oklab, var(--color-primary-600) ${SHADE[level]}, transparent)` };

const tip = (cell: ActivityCell): string =>
    cell.turns === 0
        ? `${weekdayDayLabel(cell.day)} · ${t(`sandbox.usageRhythm.idle`)}`
        : `${weekdayDayLabel(cell.day)} · ${formatMeasure(cell.value, measure)} · ${t(`sandbox.usageOverview.turnsCount`, { count: cell.turns }, cell.turns)}`;

const days = (count: number): string => t(`sandbox.usageRhythm.days`, { count }, count);
const rows = computed(() => {
    const read = facts.value;
    return [
        { label: t(`sandbox.usageRhythm.activeDays`), value: t(`sandbox.usageRhythm.ofDays`, { active: read.activeDays, span: read.spanDays }) },
        { label: t(`sandbox.usageRhythm.currentStreak`), value: days(read.currentStreak) },
        { label: t(`sandbox.usageRhythm.longestStreak`), value: days(read.longestStreak) },
        ...(read.busiest === undefined
            ? []
            : [
                  {
                      label: t(`sandbox.usageRhythm.busiestDay`),
                      value: weekdayDayLabel(read.busiest.day),
                      note: formatMeasure(read.busiest.value, measure),
                  },
              ]),
        ...(read.busiestWeekday === undefined ? [] : [{ label: t(`sandbox.usageRhythm.busiestWeekday`), value: weekdayName(read.busiestWeekday) }]),
    ];
});

// The left rail names every other row, as a printed calendar does: three names are enough to find the rest.
const WEEKDAY_ROWS = [0, 2, 4];
</script>

<template>
    <Section class="flex flex-col" :label="t(`sandbox.usageRhythm.activity`)">
        <!-- The facts stand beside the map while the card has room for both, and wrap under it once the map is too wide. -->
        <Card class="flex flex-1 flex-wrap items-start gap-x-8 gap-y-5">
            <figure class="flex min-w-0 max-w-full flex-col gap-2">
                <div class="flex gap-2">
                    <div class="grid shrink-0 grid-rows-[1rem_repeat(7,minmax(0,1fr))] gap-0.75 text-2xs leading-none text-subtle" aria-hidden="true">
                        <span />
                        <span v-for="weekday in 7" :key="weekday" class="flex items-center">{{
                            WEEKDAY_ROWS.includes(weekday - 1) ? weekdayName(weekday - 1, `short`) : ``
                        }}</span>
                    </div>
                    <!-- Sized by its weeks, and narrowed with the card when a year of them is wider than it. -->
                    <div class="min-w-0" :style="{ width: `${grid.weeks.length * 1.1}rem` }">
                        <div
                            class="grid gap-0.75"
                            :style="{ gridTemplateColumns: `repeat(${grid.weeks.length}, minmax(0, 1fr))`, gridTemplateRows: `1rem repeat(7, auto)` }"
                        >
                            <span
                                v-for="month in grid.months"
                                :key="month.week"
                                class="row-start-1 overflow-visible whitespace-nowrap text-2xs leading-none text-subtle"
                                :style="{ gridColumnStart: month.week + 1 }"
                                aria-hidden="true"
                                >{{ month.label }}</span
                            >
                            <template v-for="(week, column) in grid.weeks" :key="week[0]!.day">
                                <span
                                    v-for="(cell, row) in week"
                                    :key="cell.day"
                                    v-tooltip.top="cell.outside ? undefined : tip(cell)"
                                    class="aspect-square rounded-2xs"
                                    :class="cell.outside ? `` : cell.level === 0 ? `bg-content/6` : ``"
                                    :style="{ gridColumnStart: column + 1, gridRowStart: row + 2, ...shade(cell.level) }"
                                    :aria-label="cell.outside ? undefined : tip(cell)"
                                    :role="cell.outside ? undefined : `img`"
                                />
                            </template>
                        </div>
                    </div>
                </div>
                <figcaption class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pl-9 text-2xs text-subtle">
                    <span>{{ grid.clipped ? t(`sandbox.usageRhythm.lastYear`) : `` }}</span>
                    <span class="flex items-center gap-1" aria-hidden="true">
                        {{ t(`sandbox.usageRhythm.less`) }}
                        <span class="size-2.5 rounded-2xs bg-content/6" />
                        <span v-for="level in [1, 2, 3, 4] as const" :key="level" class="size-2.5 rounded-2xs" :style="shade(level)" />
                        {{ t(`sandbox.usageRhythm.more`) }}
                    </span>
                </figcaption>
            </figure>

            <!-- Two columns beside the map, three once wrapped under it with the card's width to spread over. -->
            <div class="@container min-w-52 flex-1">
                <dl class="grid grid-cols-2 gap-x-6 gap-y-3 @sm:grid-cols-3">
                    <div v-for="fact in rows" :key="fact.label" class="flex min-w-0 flex-col gap-1">
                        <dt class="truncate text-2xs text-muted">{{ fact.label }}</dt>
                        <dd class="text-sm font-medium leading-tight text-content">{{ fact.value }}</dd>
                        <dd v-if="fact.note !== undefined" class="text-2xs text-subtle">{{ fact.note }}</dd>
                    </div>
                </dl>
            </div>
        </Card>
    </Section>
</template>
