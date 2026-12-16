<!-- Overview before its code and its first read (/info) have come: the card as it lands, on the page's own lines
     (overviewLook.ts). The logo and the name are known already, so they are drawn for real; so are the lists' headings
     and every row's name, with each value a bar. Under the card, the disk's group for whoever may read it (its map a
     block of its height, as its own wait draws it). Drawn by the wait for the page's code (SandboxHub.vue), which is also its only wait. -->
<script setup lang="ts">
import { Card, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import OverviewSettingRow from "../OverviewSettingRow.vue";
import OverviewSettingsOutline from "./OverviewSettingsOutline.vue";
import DiskOutline from "../storage/DiskOutline.vue";
import { FIXED_VALUE, LIST, LIST_HEADING, LIST_SECTION, LIST_SECTION_AFTER, LISTS, NAMEPLATE } from "../overviewLook";

const t = useT();
const sandbox = useSandbox();
const { canShip } = useTier();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <Card class="flex flex-col gap-4" aria-hidden="true">
            <div :class="NAMEPLATE">
                <SandboxLogo :size="48" :image="sandbox.active.value?.image ?? null" :name="sandbox.active.value?.name" class="shrink-0" />
                <!-- NameplateHeading.vue: the name, then the image and the version at the line's far end. -->
                <div class="flex min-w-0 items-center gap-x-4">
                    <h2 class="-ml-1 min-w-0 truncate px-1 text-lg font-semibold">{{ sandbox.active.value?.name }}</h2>
                    <div class="ml-auto flex shrink-0 items-center gap-1.5">
                        <span class="skeleton block h-5 w-7 rounded-md" />
                        <span class="skeleton block h-5 w-12 rounded-md" />
                    </div>
                </div>
            </div>
            <div :class="LISTS">
                <section :class="LIST_SECTION">
                    <h3 :class="LIST_HEADING">{{ t(`shared.settings`) }}</h3>
                    <dl :class="LIST">
                        <OverviewSettingsOutline />
                    </dl>
                </section>
                <section :class="[LIST_SECTION, LIST_SECTION_AFTER]">
                    <h3 :class="LIST_HEADING">{{ t(`sandbox.sandboxOverview.details`) }}</h3>
                    <dl :class="LIST">
                        <OverviewSettingRow :label="t(`sandbox.sandboxOverview.runsOn`)">
                            <span :class="FIXED_VALUE"><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-20" /></span></span>
                        </OverviewSettingRow>
                        <OverviewSettingRow stacked :label="t(`sandbox.sandboxOverview.sandboxUrl`)">
                            <span :class="FIXED_VALUE"><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-56 max-w-full" /></span></span>
                            <template #action><span class="skeleton block size-5 rounded-md" /></template>
                        </OverviewSettingRow>
                    </dl>
                </section>
            </div>
        </Card>
        <!-- The disk's group, read by maintainers and up, as its own wait draws it. -->
        <DiskOutline v-if="canShip" />
    </div>
</template>
