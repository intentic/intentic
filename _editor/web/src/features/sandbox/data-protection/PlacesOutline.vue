<!-- Where data goes before the report and the posture are read: under Secure the places in use, each with its kind's icon
     and the facts under it; otherwise a row per kind of place, over the names of who receives it. Drawn by the step's own
     wait (PlacesStep.vue) and by the wait for its code (SandboxDataProtection.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useRecommends } from "./useRecommends";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

const t = useT();
const advanced = usePageAdvanced();
// Until the posture is read, Comfort's: what a sandbox starts with.
const recommends = useRecommends();
// A new sandbox's kinds of places, as the widths of their names, their descriptions and who is in them.
const PENDING_GROUPS = [
    { name: `w-20`, receives: `w-72`, who: [`w-28`] },
    { name: `w-16`, receives: `w-64`, who: [`w-20`, `w-28`, `w-24`] },
    { name: `w-32`, receives: `w-72`, who: [`w-14`, `w-28`] },
    { name: `w-36`, receives: `w-64`, who: [`w-32`] },
] as const;
</script>

<template>
    <RowGroup :label="t(`sandbox.dataProtection.inUse`)" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <SkeletonRows v-if="recommends || advanced" :rows="4" description />
        <template v-else>
            <Row v-for="group in PENDING_GROUPS" :key="group.name" indent aria-hidden="true">
                <template #lead><span class="skeleton block size-4.5 shrink-0" /></template>
                <template #title>
                    <span class="flex min-h-[1lh] items-center"><span class="skeleton block h-3.5" :class="group.name" /></span>
                </template>
                <template #description>
                    <span class="flex min-h-[1lh] items-center"><span class="skeleton block h-2.5 max-w-full" :class="group.receives" /></span>
                </template>
                <template #below>
                    <span class="flex h-4 items-center gap-4"><span v-for="width in group.who" :key="width" class="skeleton block h-2.5" :class="width" /></span>
                </template>
            </Row>
        </template>
    </RowGroup>
</template>
