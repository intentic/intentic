<!-- ONE PART OF A COMPUTER (its remote access, sound, cameras, backups, runners) AS A HEADED LIST. Beside the picture it is a
     group like any other. On a phone it is a screen, so its name heads the screen, with the computer it is on under it,
     where every one of them was headed by the computer and named itself in small type below. -->
<script setup lang="ts">
import { PageHeader, RowGroup, useDevice } from "@intentic/ui";

defineProps<{ label: string; machine: string }>();
const { mobile } = useDevice();
</script>

<template>
    <div v-if="mobile" class="flex flex-col gap-4">
        <PageHeader :title="label" :description="machine" class="!mb-0">
            <template v-if="$slots[`info`]" #info><slot name="info" /></template>
            <template v-if="$slots[`actions`]" #actions><slot name="actions" /></template>
        </PageHeader>
        <RowGroup><slot /></RowGroup>
    </div>
    <RowGroup v-else :label="label">
        <template v-if="$slots[`info`]" #info><slot name="info" /></template>
        <template v-if="$slots[`actions`]" #actions><slot name="actions" /></template>
        <slot />
    </RowGroup>
</template>
