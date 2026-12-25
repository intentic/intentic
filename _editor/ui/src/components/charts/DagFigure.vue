<!-- Renders a ```dag fence as a graph canvas (Vue Flow + dagre); loaded lazily by <MarkdownFigure> since the canvas is heavy and most documents hold none. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useNarrow } from "../../composables/useNarrow.js";
import type { DagFigure } from "../../markdown/figures.js";
import type { DagEdge, DagExtent, DagNode } from "./dagLayout.js";
import DagGraph from "./DagGraph.vue";
import { seriesColor } from "./seriesAccent.js";

const { figure } = defineProps<{ figure: DagFigure }>();

interface NodeData {
    readonly label: string;
    readonly note: string | undefined;
    readonly swatch: string;
}

const nodes = computed<DagNode<NodeData>[]>(() =>
    figure.nodes.map((node) => ({
        id: node.id,
        data: { label: node.label, note: node.note, swatch: seriesColor(node.accent) },
        // The id is the stable name the rest of the document (and the author) refers to the box by, and it is
        // often the package path the label paraphrases: worth having on hover.
        tooltip: node.id,
    })),
);

const edges = computed<DagEdge[]>(() => figure.edges.map((edge) => ({ from: edge.from, to: edge.to, dashed: edge.dashed })));

/* A chain side by side in a narrow column is too small to read, so there it runs downwards. */
const NARROW_REM = 30;
const canvas = ref<HTMLElement>();
const isNarrow = useNarrow(canvas, NARROW_REM);
const direction = computed(() => (isNarrow.value && figure.nodes.length > 2 ? `TB` : figure.direction));

/* The frame is as tall as the picture is once it fits the width, never drawn larger than it is, and pannable past 30rem. */
const INSET = 1.2;
const placed = ref<DagExtent>();
const frame = computed(() => {
    const { width, height } = placed.value ?? { width: 1, height: 1 };
    const tall = height * INSET + 24;
    return { aspectRatio: `${width * INSET} / ${tall}`, maxHeight: `min(30rem, ${tall}px)` };
});
</script>

<template>
    <figure class="my-4 flex flex-col gap-2">
        <figcaption v-if="figure.title !== undefined" class="text-xs font-medium text-content">{{ figure.title }}</figcaption>
        <!-- DagGraph requires its parent to size it (single root, h-full w-full). One a direction: Vue Flow leaves the boxes of a
             graph it already holds where they stood when all of them turn. -->
        <div ref="canvas" class="min-h-20 w-full rounded-lg bg-content/[0.04]" :style="frame">
            <DagGraph
                :key="direction"
                :nodes="nodes"
                :edges="edges"
                :direction="direction"
                :node-height="56"
                :magnify="false"
                :wheel-zoom="false"
                @placed="placed = $event"
            >
                <template #node="{ node }">
                    <div class="flex h-full items-center gap-2 px-2.5">
                        <!-- The node identity swatch is separate from the text color for contrast. -->
                        <span class="size-2 shrink-0 rounded-full" :style="{ background: node.data.swatch }" />
                        <span class="flex min-w-0 flex-col">
                            <span class="truncate text-xs font-medium text-content">{{ node.data.label }}</span>
                            <span v-if="node.data.note !== undefined" class="truncate text-2xs text-muted">{{ node.data.note }}</span>
                        </span>
                    </div>
                </template>
            </DagGraph>
        </div>
    </figure>
</template>
