<!-- One thing waiting on the reader: what a yes does as its title, who and when under it, what to read before answering, and the
answer at the foot, after what it is about. Each is a card of its own, so a foot belongs to one question. Its answers wear
`flex-auto`, so on a phone they share the line, and the last takes one of its own where they do not fit. -->
<script setup lang="ts">
import { Row, RowGroup, useDevice } from "@intentic/extension-ui";

defineProps<{
    /** What a yes does, whole: a title the reader decides by is never cut. */
    title: string;
}>();

// What is read starts under the title, but a phone has no column to spare for the mark beside it.
const { mobile } = useDevice();
</script>

<template>
    <RowGroup density="comfortable">
        <Row :indent="!mobile">
            <template #lead="{ mark }"><slot name="lead" :mark="mark" /></template>
            <template #title><span class="block wrap-break-word leading-snug">{{ title }}</span></template>
            <template #description><slot name="facts" /></template>
            <template #below>
                <div class="flex flex-col gap-4 pt-1 pb-1">
                    <slot />
                    <div v-if="$slots[`when`] || $slots[`actions`]" class="flex items-center justify-between gap-x-4 gap-y-3" :class="mobile ? `flex-wrap` : ``">
                        <!-- Its words wrap beside the answer rather than pushing it onto a line of its own; a phone's answer has that line. -->
                        <div v-if="$slots[`when`]" class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" :class="mobile ? `` : `flex-1`"><slot name="when" /></div>
                        <div
                            v-if="$slots[`actions`]"
                            class="flex items-center gap-2"
                            :class="mobile ? `w-full flex-wrap` : `ml-auto shrink-0`"
                        >
                            <slot name="actions" />
                        </div>
                    </div>
                </div>
            </template>
        </Row>
    </RowGroup>
</template>
