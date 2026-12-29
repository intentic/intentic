<!-- The rail tile's number inside its page (attention.ts, switchedOffBadge), on the shelf and the heading it leads to: the tile's plate, with its words for a reader who hears the page. -->
<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import { tonePlate } from "@intentic/extension-ui";

const { badge } = defineProps<{ badge: ViewBadge | undefined }>();
</script>

<template>
    <span
        v-if="badge?.count"
        :class="tonePlate(badge.tone ?? `info`, `inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-2xs leading-none font-semibold tabular-nums select-none`)"
        role="img"
        :aria-label="badge.tooltip"
        >{{ badge.count > 99 ? `99+` : badge.count }}</span
    >
</template>
