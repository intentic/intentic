<!-- The copy page before its code or its first answer has come: the sandbox it copies from, and the groups to tick. -->
<script setup lang="ts">
import { RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const { part = false } = defineProps<{
    /** Only the list, under the sandbox already drawn. */
    part?: boolean;
}>();

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="flex flex-col gap-6">
        <RowGroup v-if="!part" :label="t(`sandbox.copy.from`)"><SkeletonRows :rows="1" /></RowGroup>
        <RowGroup :label="t(`sandbox.copy.whatToCopy`)"><SkeletonRows :rows="5" /></RowGroup>
    </div>
</template>
