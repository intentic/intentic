<!-- The Apps tile's chip inside its view (runBadge.ts), for a row of the index and the heading it leads to: the number, and
     its words for a reader who hears the page. Beside a word it overlaps nothing, so it has no ring to cut it out. -->
<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import { computed } from "vue";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";

const { badge } = defineProps<{ badge: ViewBadge | undefined }>();

const words = computed(() => [badge?.tooltip, badge?.running].filter((part) => part !== undefined).join(` · `));
</script>

<template>
    <span v-if="badge !== undefined" class="inline-flex shrink-0 text-2xs [--ui-tile-ground:transparent]" role="img" :aria-label="words" data-run-badge><ViewBadgeChip :badge="badge" /></span>
</template>
