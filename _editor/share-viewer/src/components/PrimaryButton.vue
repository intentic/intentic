<script setup lang="ts">
import type { VNode } from "vue";

// The page's one filled action (Open, Email me a code, Send report, Download). Drawn here rather than with the kit's
// <Button> on purpose: that one is PrimeVue's, with its whole theme preset, and this page, which a stranger opens
// cold on a phone, loads no PrimeVue at all (share-view makes the same choice). Same tokens, same disabled ink.

const { type = `button`, busy = false } = defineProps<{ type?: `button` | `submit`; busy?: boolean }>();
defineSlots<{ default?: () => VNode[] }>();
</script>

<template>
    <!-- allow(buttons): the kit's <Button> is PrimeVue's and this page loads no PrimeVue; see the comment above. -->
    <button
        :type="type"
        :aria-busy="busy"
        class="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary-fill px-5 text-sm font-medium text-fill-content transition-colors hover:bg-primary-fill-hover disabled:cursor-default disabled:bg-overlay disabled:text-subtle"
    >
        <Icon v-if="busy" name="spinner" spin />
        <slot />
    </button>
</template>
