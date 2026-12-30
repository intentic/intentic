<!-- Where a sign-in stands, in one row of names: what is behind is ticked, what is ahead is quiet. -->
<script setup lang="ts">
const { steps, at, stalled = false } = defineProps<{
    readonly steps: readonly string[];
    /** The step the reader is on; past the last one, all of them are done. */
    readonly at: number;
    /** That step waits for an answer, or failed. */
    readonly stalled?: boolean;
}>();

const mark = (index: number): string => {
    if (index < at) {
        return `text-success`;
    }
    if (index > at) {
        return `text-muted`;
    }
    return stalled ? `text-warning` : `text-accent`;
};
</script>

<template>
    <ol class="mt-7 flex flex-col gap-x-6 gap-y-2.5 text-left sm:w-max sm:max-w-[calc(100vw-3rem)] sm:flex-row sm:flex-wrap sm:justify-center">
        <li
            v-for="(step, index) in steps"
            :key="step"
            class="flex items-center gap-2 text-sm"
            :class="index === at ? `font-medium text-content` : `text-muted`"
            :aria-current="index === at ? `step` : undefined"
        >
            <span class="step-mark flex size-6 shrink-0 items-center justify-center rounded-full text-xs tabular-nums" :class="mark(index)">
                <Icon v-if="index < at" name="check" />
                <template v-else>{{ index + 1 }}</template>
            </span>
            {{ step }}
        </li>
    </ol>
</template>

<style scoped>
/* The app's small plate, opaque: it stands on the picture. */
.step-mark {
    background: var(--ui-plate), var(--color-card);
    box-shadow: var(--ui-plate-shadow);
}
</style>
