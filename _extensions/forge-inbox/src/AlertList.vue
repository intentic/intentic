<script setup lang="ts">
import { computed } from "vue";
import { alertLinesOf } from "./alertLines";
import { t } from "./i18n.js";
import type { Item } from "./wire";

// What opens under a batch of security alerts: how bad, what, and where, a line a problem (alertLines.ts). The names are a
// scanner's, drawn as text.
const { item } = defineProps<{ item: Item }>();

const INK = { critical: `text-danger`, high: `text-warning`, medium: `text-muted`, low: `text-subtle` } as const;
const lines = computed(() => alertLinesOf(item));
</script>

<template>
    <ul class="flex flex-col gap-1.5 pt-1">
        <li v-for="line in lines" :key="line.name" class="flex min-w-0 items-baseline gap-2 text-sm">
            <span class="w-14 shrink-0 text-xs" :class="INK[line.severity]">{{ t(`severity.${line.severity}`) }}</span>
            <div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <a :href="line.url" target="_blank" rel="noopener" class="min-w-0 wrap-anywhere underline-offset-2 hover:underline">{{ line.name }}</a>
                <span v-if="line.note" class="min-w-0 text-xs wrap-anywhere text-subtle">{{ line.note }}</span>
            </div>
        </li>
    </ul>
</template>
