<!-- Dispatches one authored figure fence to the component that draws it. -->
<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import { loadChunk } from "../../lib/loadChunk.js";
import type { Figure } from "../../markdown/figures.js";
import BarChart from "./BarChart.vue";
import StatStrip from "./StatStrip.vue";

defineProps<{ figure: Figure }>();

/* Heavy diagram renderers load on demand so prose-only surfaces never pay for mermaid or Vue Flow/dagre up front. */
const DagFigure = defineAsyncComponent(() => loadChunk(() => import("./DagFigure.vue")));
const MermaidDiagram = defineAsyncComponent(() => loadChunk(() => import("./MermaidDiagram.vue")));
</script>

<template>
    <!-- Mermaid draws itself, palette and all (mermaidTheme.ts): the only figure kind whose picture this file does not compose. -->
    <MermaidDiagram v-if="figure.kind === `mermaid`" :code="figure.code" />
    <BarChart v-else-if="figure.kind === `bars`" :items="figure.items" :title="figure.title" />
    <StatStrip v-else-if="figure.kind === `stats`" :items="figure.items" />
    <DagFigure v-else :figure="figure" />
</template>
