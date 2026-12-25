<!-- What one reading came to: a tag for a measured change, plain words for a row with no answer yet. The statistics behind
     the words (the likely range, the samples the row stands on) are a hover away for whoever asks, not printed for everyone;
     a dotted underline on an open row says so. -->
<script setup lang="ts">
import { type IconName, StatusBadge, type StatusVariant, type Tip } from "@intentic/ui";

defineProps<{
    result: string;
    tag: { readonly variant: StatusVariant; readonly icon: IconName } | undefined;
    tip: Tip | undefined;
}>();
</script>

<template>
    <StatusBadge
        v-if="tag"
        v-tooltip.top="tip"
        :tabindex="tip === undefined ? undefined : 0"
        :variant="tag.variant"
        :icon="tag.icon"
        :label="result"
        :class="tip === undefined ? `` : `cursor-help`"
    />
    <span
        v-else
        v-tooltip.top="tip"
        :tabindex="tip === undefined ? undefined : 0"
        class="inline-block text-subtle"
        :class="tip === undefined ? `` : `cursor-help underline decoration-line-strong decoration-dotted underline-offset-3`"
        >{{ result }}</span
    >
</template>
