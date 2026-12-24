<script setup lang="ts">
import { computed } from "vue";
import {
    formatAge,
    formatResetSoonOrAt,
    meterFill,
    meterTint,
    meterTrack,
    type PlanLimitPool,
    poolGroupName,
    poolGroups,
    poolRowLabel,
    remainingFigure,
    spendablePools,
    usageTone,
} from "../../../models/providers/usage/usageStatus";
import { poolNote } from "../../../models/providers/usage/usageNotes";
import type { AccountHeadroom } from "../../../models/providers/capacity/heardRunOut";
import { poolPace } from "../../../models/providers/capacity/usagePace";
import PaceMark from "../../../parts/providers/PaceMark.vue";
import { useT } from "@intentic/ui/i18n";

// What an account has left, as the small table a meter opens on hover (UsageMeter): one line a limit, how long it runs,
// its draining bar, what is left and when it comes back, under the models it meters where the provider meters families
// apart. "Left" and "Resets" are said once, over their columns. Words stand under the table only for what changes what a
// reader would do: a limit that runs dry before it resets, a figure that is old, or one that can't be trusted.

const t = useT();

const { headroom } = defineProps<{
    headroom: AccountHeadroom;
    // Own spend on this account, e.g. '14 turns · 2.1M/40k · $3.12'.
    activity?: string | undefined;
}>();

interface CardRow {
    readonly pool: PlanLimitPool;
    readonly label: string;
    readonly figure: string;
    // Absent for an untouched limit too: nothing of it is waiting to come back, and Google restates one as a whole length
    // away on every read, a countdown that never moves.
    readonly resets: string | undefined;
    readonly note: { readonly text: string; readonly tone: string } | undefined;
}

interface CardSection {
    readonly id: string;
    readonly heading: string | undefined;
    readonly rows: readonly CardRow[];
}

const sections = computed(() =>
    poolGroups(spendablePools(headroom.pools)).map(({ id, entries }): CardSection => {
        const first = entries[0]?.item;
        // A lone limit of no stated length is its group's one line, named as the group, so nothing is left to head.
        const lone = entries.length === 1 && first?.periodSeconds === undefined;
        const name = first === undefined ? undefined : poolGroupName(first);
        return {
            id,
            heading: lone ? undefined : name,
            rows: entries.map(({ item: pool }) => ({
                pool,
                label: lone && name !== undefined ? name : poolRowLabel(pool),
                figure: remainingFigure(pool.percent, headroom.stale),
                resets: pool.resetsAt === undefined || pool.percent <= 0 ? undefined : formatResetSoonOrAt(pool.resetsAt),
                note: poolNote(pool),
            })),
        };
    }),
);
const anyResets = computed(() => sections.value.some((section) => section.rows.some((row) => row.resets !== undefined)));

// Under the table, most serious first.
const notes = computed(() =>
    [
        // Spent by another of the owner's sandboxes on this account, so the spent limits above don't read as this one's doing.
        headroom.heardRunOut === undefined ? undefined : { tone: `text-warning`, text: t(`common.usageRing.ranOutElsewhere`, { when: formatAge(headroom.heardRunOut) }) },
        headroom.unmetered === undefined ? undefined : { tone: `text-warning`, text: t(`common.usageRing.unmetered`, { model: headroom.unmetered }) },
        headroom.contradicted === undefined ? undefined : { tone: `text-warning`, text: t(`common.usageRing.contradicted`, { model: headroom.contradicted }) },
        // Measured, with every limit since reset; distinct from unmeasured, which draws no meter at all.
        headroom.pools.length > 0 ? undefined : { tone: `text-muted`, text: t(`common.usageRing.everyPoolResetFull`) },
        // How old the figures are is said once they are old: that is what the ≤ on them means.
        headroom.stale ? { tone: `text-subtle`, text: t(`common.usageRing.checked`, { when: formatAge(headroom.measuredAt) }) } : undefined,
    ].filter((note) => note !== undefined),
);
</script>

<template>
    <!-- As wide as its table needs in the reader's language; the sentences (`w-0 min-w-full`) wrap to that rather than widen it. -->
    <div class="ui-anchored-surface w-max min-w-72 max-w-sm gap-2.5 px-3.5 py-3 text-left">
        <div v-if="sections.length > 0" class="grid grid-cols-[auto_minmax(3rem,1fr)_auto_auto] items-center gap-x-2.5 gap-y-1.5">
            <template v-for="(section, index) in sections" :key="section.id">
                <!-- The first heading shares its line with the columns' names; the card's own name stands there where a plan is one undivided allowance. -->
                <template v-if="index === 0">
                    <span class="col-span-2 min-w-0 truncate text-xs font-medium text-content">{{ section.heading ?? t(`shared.planLimits`) }}</span>
                    <span class="text-right text-2xs text-subtle">{{ t(`sandbox.planLimitsPanel.left`) }}</span>
                    <span class="text-right text-2xs text-subtle">{{ anyResets ? t(`sandbox.planLimitsPanel.resetsLabel`) : `` }}</span>
                </template>
                <span v-else-if="section.heading !== undefined" class="col-span-4 min-w-0 truncate pt-2 text-xs font-medium text-content">{{ section.heading }}</span>

                <template v-for="row in section.rows" :key="row.pool.id">
                    <!-- The limit the next turn meets first is in full ink: the one the figure beside the meter came from. -->
                    <span class="max-w-36 truncate text-xs" :class="row.pool.id === headroom.binding?.id ? `text-content` : `text-muted`">{{ row.label }}</span>
                    <!-- The fill is what is left; a spent limit tints its empty track, so it can't read as no reading at all. The
                         tick is where an even spend would have the fill by now. -->
                    <span class="relative block">
                        <span class="block h-1.5 overflow-hidden rounded-full" :class="meterTrack(row.pool.percent)">
                            <span
                                class="ui-meter-fill block h-full rounded-full"
                                :class="usageTone(row.pool.percent)"
                                :style="{ width: `${meterFill(row.pool.percent)}%`, ...meterTint(row.pool.percent) }"
                            />
                        </span>
                        <PaceMark :pace="poolPace(row.pool)" />
                    </span>
                    <span class="text-right text-xs font-medium tabular-nums" :class="usageTone(row.pool.percent)" :style="meterTint(row.pool.percent)">{{ row.figure }}</span>
                    <span class="text-right text-2xs tabular-nums text-subtle">{{ row.resets }}</span>
                    <span v-if="row.note !== undefined" class="col-span-4 -mt-0.5 block w-0 min-w-full text-2xs first-letter:uppercase" :class="row.note.tone">{{ row.note.text }}</span>
                </template>
            </template>
        </div>

        <p v-for="note in notes" :key="note.text" class="w-0 min-w-full text-2xs leading-relaxed first-letter:uppercase" :class="note.tone">{{ note.text }}</p>

        <!-- Kept apart from the limits above: those are the plan's allowances, this is spend against them. -->
        <div v-if="activity" class="flex flex-col gap-0.5">
            <span class="text-xs font-medium text-content">{{ t(`shared.thisSandbox`) }}</span>
            <p class="w-0 min-w-full text-2xs leading-relaxed text-muted">{{ activity }}</p>
        </div>
    </div>
</template>
