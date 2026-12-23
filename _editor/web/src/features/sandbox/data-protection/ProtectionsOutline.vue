<!-- Protections before the report, the preset and the posture are read: the list a new sandbox gets. Under Secure that is
     Recommended, each protection's name and state over the ticks it would change, its apply button a block of its size
     since it carries a count. Otherwise it is what is in place, a line each with its Change. Drawn by the step's own wait
     (ProtectionsStep.vue) and by the wait for its code (SandboxDataProtection.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useRecommends } from "./useRecommends";

const t = useT();
// Until the posture is read, Comfort's: what a sandbox starts with.
const recommends = useRecommends();
// The ticks under each row, as the widths of their lines. A new sandbox is offered most of the protections; most change
// one setting, and how long records are kept and who approves sending change several.
const PENDING_TICKS = [[`w-40`], [`w-64`, `w-56`, `w-60`, `w-64`, `w-56`], [`w-44`], [`w-60`, `w-56`, `w-48`], [`w-64`, `w-60`]] as const;
// What a new sandbox has in place, as the widths of the names.
const PENDING_IN_PLACE = [`w-28`, `w-36`, `w-32`, `w-40`, `w-28`, `w-36`] as const;
</script>

<template>
    <RowGroup v-if="recommends" :label="t(`sandbox.dataProtection.recommended`)" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <template #actions><span class="skeleton block h-7 w-28 rounded-md" aria-hidden="true" /></template>
        <Row v-for="(ticks, index) in PENDING_TICKS" :key="index" indent aria-hidden="true">
            <template #title>
                <span class="flex min-h-[1lh] items-center"><span class="skeleton block h-3.5" :class="index % 2 === 1 ? `w-32` : `w-28`" /></span>
            </template>
            <template #control><span class="skeleton block h-5 w-12 rounded-full" /></template>
            <template #below>
                <span class="flex flex-col gap-1.5">
                    <span v-for="(width, tick) in ticks" :key="tick" class="flex h-4 items-center gap-2">
                        <span class="skeleton block size-4 shrink-0 rounded" /><span class="skeleton block h-2.5" :class="width" />
                    </span>
                </span>
            </template>
        </Row>
    </RowGroup>
    <RowGroup v-else :label="t(`sandbox.dataProtection.inPlace`)" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <Row v-for="(width, index) in PENDING_IN_PLACE" :key="index" aria-hidden="true">
            <template #title>
                <span class="flex min-h-[1lh] items-center"><span class="skeleton block h-3.5" :class="width" /></span>
            </template>
            <template #control>
                <!-- Its state and its Change, both words: a boxed block there promised a button the row does not have. -->
                <span class="flex h-7 items-center gap-4 pe-2"
                    ><span class="skeleton block h-2.5 w-7" /><span class="skeleton block h-2.5 w-12"
                /></span>
            </template>
        </Row>
    </RowGroup>
</template>
