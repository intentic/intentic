<script setup lang="ts">
import type { VNode } from "vue";

// The page's one filled action (Open, Email me a code, Send report, Download). Drawn here rather than with the kit's
// <Button> on purpose: that one is PrimeVue's, with its whole theme preset, and this page, which a stranger opens
// cold on a phone, loads no PrimeVue at all. It wears that button's class, so in the dark it is the skin's own plate; on
// paper it is filled.

const { type = `button`, busy = false } = defineProps<{ type?: `button` | `submit`; busy?: boolean }>();
defineSlots<{ default?: () => VNode[] }>();
</script>

<template>
    <!-- allow(buttons): the kit's <Button> is PrimeVue's and this page loads no PrimeVue; see the comment above. -->
    <button
        :type="type"
        :aria-busy="busy"
        class="p-button inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border px-5 text-sm font-semibold transition-colors disabled:cursor-default daylight:font-medium daylight:enabled:bg-primary-fill daylight:enabled:text-fill-content daylight:enabled:hover:bg-primary-fill-hover"
    >
        <Icon v-if="busy" name="spinner" spin />
        <slot />
    </button>
</template>
