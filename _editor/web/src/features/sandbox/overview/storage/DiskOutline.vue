<!-- The disk's group before its first read: its fixed heading, the scan press as a block, and the map (DiskMap.vue) as
     what is free, the meter, the line under it, the tiles' block of 13rem and their legend. Drawn by the group's own wait
     (SandboxStorageCard.vue) and inside the Overview's outline while the page's code is on its way (OverviewOutline.vue),
     so the two cannot differ. -->
<script setup lang="ts">
import { RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <RowGroup :label="t(`sandbox.sandboxStorageCard.heading`)" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <template #actions><span class="skeleton block h-7 w-28 rounded-lg" aria-hidden="true" /></template>
        <RowNote variant="block" aria-hidden="true">
            <div class="flex flex-col">
                <span class="flex h-[1lh] items-center text-lg"><span class="skeleton block h-4 w-40" /></span>
                <span class="skeleton mt-2 block h-2.5 w-full rounded-full" />
                <span class="mt-2 flex items-center justify-between text-xs">
                    <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-32" /></span>
                    <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-44" /></span>
                </span>
                <span class="skeleton mt-3 block h-52 w-full rounded-md" />
                <span class="mt-2.5 flex gap-x-4 text-2xs">
                    <span v-for="width in [`w-36`, `w-24`, `w-28`]" :key="width" class="flex h-[1lh] items-center"><span class="skeleton block h-2.5" :class="width" /></span>
                </span>
            </div>
        </RowNote>
    </RowGroup>
</template>
