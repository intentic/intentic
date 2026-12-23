<!-- A connection's state as the dot every list in the app puts one in; a spinner over the same spot while something is
     moving it, so a row's name does not shift when its work starts or ends. -->
<script setup lang="ts">
import { type StatusVariant, toneDot } from "@intentic/ui";

const { tone, label, busy = false } = defineProps<{
    /** Undefined for a connection that does not exist yet: a hollow dot. */
    tone?: StatusVariant | undefined;
    label: string;
    busy?: boolean;
}>();
</script>

<template>
    <span class="relative inline-flex h-1.5 w-1.5 shrink-0" role="img" :aria-label="label" v-tooltip.top="label">
        <Icon v-if="busy" name="spinner" spin class="absolute top-1/2 left-1/2 size-3 max-w-none -translate-x-1/2 -translate-y-1/2 text-info" aria-hidden="true" />
        <span v-else-if="tone === undefined" class="h-1.5 w-1.5 rounded-full border border-line-strong" />
        <span v-else :class="toneDot(tone, `h-1.5 w-1.5 rounded-full`)" />
    </span>
</template>
