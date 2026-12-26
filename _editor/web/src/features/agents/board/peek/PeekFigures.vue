<!-- The peek's short facts: each its name and what it comes to, one after another on as few lines as they need, since a row
     apiece took ten lines to say ten words. -->
<script setup lang="ts">
import { toneInk } from "@intentic/ui";
import type { PeekFigure } from "./peekFigures";

defineProps<{ figures: readonly PeekFigure[] }>();
</script>

<template>
    <dl class="flex flex-wrap gap-x-3.5 gap-y-1">
        <div v-for="figure in figures" :key="figure.label" class="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5" :data-peek-fact="figure.fact">
            <dt class="max-w-full wrap-anywhere text-subtle">{{ figure.label }}</dt>
            <dd class="max-w-full tabular-nums" :class="[figure.mono ? `break-all font-mono` : `wrap-anywhere`, figure.tone === undefined ? `text-content` : toneInk(figure.tone)]">{{ figure.value }}</dd>
        </div>
    </dl>
</template>
