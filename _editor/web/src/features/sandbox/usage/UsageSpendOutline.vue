<!-- Spend before the ledger is read: the overview card it opens on, its figure's name and the line under it drawn for real
     since the measure decides them, the figure, the split and the facts as bars, and the chart as a block of its height.
     Drawn by the ledger's own wait and by the wait for the part's code (SandboxUsage.vue), so the two cannot differ; the
     code's wait draws the filter row above it too, inert, which the ledger's own wait has for real. -->
<script setup lang="ts">
import { Card } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import UsageFilters from "./UsageFilters.vue";
import type { UsageMeasure } from "./usageChart";

const { filters = true, measure = `cost` } = defineProps<{
    /** Whether the filter row above the card is drawn as well: only while the part's own code is on its way. */
    filters?: boolean;
    /** What the card will measure, which names its figure (UsageOverview.vue). */
    measure?: UsageMeasure;
}>();

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{{ t(`sandbox.sandboxUsage.readingLedger`) }}</span>
        <UsageFilters v-if="filters" inert aria-hidden="true" preset="30d" :measure provider="all" reading :provider-options="[]" :refresh="() => undefined" />
        <!-- UsageOverview.vue's card: the figure over its split, the chart beside them where there is room, the facts under. -->
        <Card class="@container flex flex-col gap-6" aria-hidden="true">
            <div class="grid gap-6 @3xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] @3xl:gap-8">
                <div class="flex min-w-0 flex-col gap-4">
                    <div class="flex min-w-0 flex-col gap-1.5">
                        <div class="flex min-h-5 items-center text-xs text-muted">
                            {{ measure === `cost` ? t(`sandbox.usageOverview.apiCost`) : t(`sandbox.usageOverview.tokens`) }}
                        </div>
                        <!-- The figure's own size (UsageOverview.vue), which follows the card's width. -->
                        <span class="skeleton block h-[clamp(2.25rem,12cqi,3.25rem)] w-48 max-w-full" />
                        <span class="flex min-h-4 items-center"><span class="skeleton block h-2.5 w-36" /></span>
                        <p v-if="measure === `cost`" class="text-2xs text-subtle">{{ t(`sandbox.usageOverview.notBilled`) }}</p>
                    </div>
                    <ul class="flex flex-col gap-2">
                        <li v-for="width in [`w-48`, `w-40`]" :key="width" class="flex min-w-0 flex-col gap-1">
                            <span class="flex h-4 items-center"><span class="skeleton block h-2.5 max-w-full" :class="width" /></span>
                            <span class="skeleton ml-4 block h-1 rounded-full" />
                        </li>
                    </ul>
                </div>
                <!-- The chart's plot (UsageColumnChart.vue, 11rem) beside its scale, over the line of its dates. -->
                <div class="flex flex-col gap-2 self-end">
                    <div class="flex gap-2">
                        <span class="flex h-44 w-11 shrink-0 flex-col items-end justify-between">
                            <span v-for="tick in 3" :key="tick" class="skeleton block h-2.5 w-8 -translate-y-1/2" />
                        </span>
                        <span class="skeleton block h-44 min-w-0 flex-1" />
                    </div>
                    <span class="h-4" />
                </div>
            </div>
            <div class="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-line-subtle pt-5 @md:grid-cols-3 @3xl:grid-cols-5">
                <span v-for="index in 5" :key="index" class="flex flex-col gap-1">
                    <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-14" /></span>
                    <span class="skeleton block h-[1.125rem] w-20" />
                    <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-10" /></span>
                </span>
            </div>
        </Card>
    </div>
</template>
