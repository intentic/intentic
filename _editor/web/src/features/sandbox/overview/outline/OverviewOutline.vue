<!-- Overview before its code and its first read (/info) have come: the card as it lands, on the page's own lines
     (overviewLook.ts). The logo and the name are known already, so they are drawn for real; so is every
     row's name, with each value a bar. Under the card, the disk's group for whoever may read it (its map a
     block of its height, as its own wait draws it). Drawn by the wait for the page's code (SandboxHub.vue), which is also its only wait. -->
<script setup lang="ts">
import { Card, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import { storedDetail } from "../../../../parts/sandbox/detailLevel";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewRowsOutline from "./OverviewRowsOutline.vue";
import DiskOutline from "../storage/DiskOutline.vue";
import { LIST, LISTS, LISTS_ONE, NAMEPLATE } from "../overviewLook";

const t = useT();
const sandbox = useSandbox();
const { canShip } = useTier();
// The page's own level (SandboxOverview.vue `usePageDetail`), read where it is kept: the page is not here yet to ask.
const { level } = storedDetail(`page:overview`);
const advanced = computed(() => level.value === `advanced`);
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <Card class="flex flex-col gap-4" aria-hidden="true">
            <div :class="NAMEPLATE">
                <SandboxLogo :size="48" :image="sandbox.active.value?.image ?? null" :name="sandbox.active.value?.name" class="shrink-0" />
                <!-- NameplateHeading.vue: the name, then the version at the line's far end. -->
                <div class="flex min-w-0 items-center justify-between gap-x-4">
                    <h2 class="-ml-1 min-w-0 truncate px-1 text-lg font-semibold">{{ sandbox.active.value?.name }}</h2>
                    <span class="skeleton block h-5 w-16 shrink-0 rounded-md" />
                </div>
            </div>
            <div :class="advanced ? LISTS : LISTS_ONE">
                <dl :class="LIST"><OverviewRowsOutline :list="advanced ? `agents` : `answers`" /></dl>
                <dl v-if="advanced" :class="LIST">
                    <OverviewSettingRow icon="desktop" :label="t(`sandbox.sandboxOverview.runsOn`)"><span class="skeleton block h-2.5 w-20" /></OverviewSettingRow>
                    <OverviewSettingRow icon="memory" :label="t(`sandbox.sandboxOverview.resources`)"><span class="skeleton block h-2.5 w-24" /></OverviewSettingRow>
                    <OverviewRowsOutline list="machine" />
                    <OverviewSettingRow icon="globe" :label="t(`sandbox.sandboxOverview.address`)">
                        <span class="skeleton block h-2.5 w-48 max-w-full" />
                        <template #action><span class="skeleton block size-5 rounded-md" /></template>
                    </OverviewSettingRow>
                </dl>
            </div>
        </Card>
        <!-- The disk's group, read by maintainers and up, as its own wait draws it. -->
        <DiskOutline v-if="advanced && canShip" />
    </div>
</template>
