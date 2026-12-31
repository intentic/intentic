<!-- The × that puts a dock line away: last in its row, or on the title's where it is the only press (ChatDockRow). -->
<script setup lang="ts">
import { ui } from "@intentic/ui";

const { label } = defineProps<{ label: string }>();
</script>

<template>
    <button type="button" :class="ui.iconButton({ size: `sm`, tone: `subtle` })" :aria-label="label" v-tooltip.top="label">
        <Icon name="times" class="text-2xs" />
    </button>
</template>
