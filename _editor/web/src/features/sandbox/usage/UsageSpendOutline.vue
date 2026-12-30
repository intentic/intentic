<!-- Spend before the ledger is read: the overview card it opens on, its figure's name and who bills it drawn for real since
     the measure decides them, the figures and the split as bars, and the chart as a block of its height.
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
        <!-- UsageOverview.vue's card: the band of figures, the split's line and the chart under it, the figures last where the
             card is narrow. -->
        <Card class="@container flex flex-col gap-6" aria-hidden="true">
            <div class="contents @min-[40rem]:grid @min-[40rem]:grid-cols-[minmax(0,2fr)_minmax(0,5fr)] @min-[40rem]:items-end @min-[40rem]:gap-x-6 @3xl:gap-x-8">
                <div class="flex min-w-0 flex-col gap-1.5">
                    <div class="flex min-h-5 items-center gap-1.5 text-xs whitespace-nowrap text-muted">
                        <span class="shrink-0">{{ measure === `cost` ? t(`sandbox.usageOverview.apiCost`) : t(`sandbox.usageOverview.tokens`) }}</span>
                        <span v-if="measure === `cost`" class="text-2xs text-subtle">{{ t(`sandbox.usageOverview.notBilled`) }}</span>
                    </div>
                    <!-- The figure's own size (UsageOverview.vue), which follows its column's width. -->
                    <div class="@container/figure min-w-0"><span class="skeleton block h-[min(3.25rem,18cqi)] w-48 max-w-full" /></div>
                    <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-36 max-w-full" /></span>
                </div>
                <div
                    class="order-last grid grid-cols-[minmax(max-content,8fr)_minmax(max-content,9fr)_minmax(max-content,10fr)] gap-x-3 gap-y-4 border-t border-line-subtle pt-5 @lg:grid-cols-[minmax(max-content,9fr)_minmax(max-content,9fr)_minmax(max-content,11fr)_minmax(max-content,8fr)_minmax(max-content,12fr)] @min-[40rem]:order-none @min-[40rem]:border-0 @min-[40rem]:pt-0"
                >
                    <span v-for="index in 5" :key="index" class="flex min-w-0 flex-col gap-1">
                        <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-14 max-w-full" /></span>
                        <span class="skeleton block h-[1.125rem] w-16 max-w-full @3xl:h-5" />
                        <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-10" /></span>
                    </span>
                </div>
            </div>
            <div class="flex min-w-0 flex-col gap-5">
                <div class="grid gap-x-6 gap-y-1.5 @sm:grid-cols-2 @lg:flex @lg:flex-wrap">
                    <span v-for="width in [`w-40`, `w-32`]" :key="width" class="flex h-4 items-center"
                        ><span class="skeleton block h-2.5 max-w-full" :class="width"
                    /></span>
                </div>
                <!-- The chart's plot (UsageColumnChart.vue) beside its scale, over the line of its dates. -->
                <div class="flex gap-2.5">
                    <span class="flex h-44 w-8 shrink-0 flex-col justify-between @3xl:h-56">
                        <span v-for="tick in 3" :key="tick" class="flex h-0 items-center"><span class="skeleton block h-2.5 w-full" /></span>
                    </span>
                    <span class="flex min-w-0 flex-1 flex-col gap-2">
                        <span class="skeleton block h-44 @3xl:h-56" />
                        <span class="h-4" />
                    </span>
                </div>
            </div>
        </Card>
    </div>
</template>
