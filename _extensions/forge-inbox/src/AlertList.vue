<script setup lang="ts">
import type { Alert } from "./wire";

// What opens under a batch of security alerts: each one still open, worst first, linked to its page on GitHub. The
// scanner's words, drawn as text.
defineProps<{ alerts: readonly Alert[] }>();

const INK = { critical: `text-danger`, high: `text-warning`, medium: `text-muted`, low: `text-subtle` } as const;
const placeOf = (alert: Alert): string | undefined => (alert.line === undefined ? alert.path : `${alert.path}:${alert.line}`);
</script>

<template>
    <ul class="flex flex-col gap-1.5 py-1">
        <li v-for="alert in alerts" :key="alert.url" class="flex min-w-0 flex-col">
            <div class="flex min-w-0 items-baseline gap-2 text-xs">
                <span class="shrink-0" :class="INK[alert.severity]">{{ alert.severity }}</span>
                <a :href="alert.url" target="_blank" rel="noopener" class="shrink-0 font-mono text-link underline-offset-2 hover:underline">{{ alert.rule }}</a>
                <span class="min-w-0 truncate font-mono text-subtle">{{ placeOf(alert) }}</span>
            </div>
            <p class="text-sm break-words">{{ alert.message }}</p>
        </li>
    </ul>
</template>
