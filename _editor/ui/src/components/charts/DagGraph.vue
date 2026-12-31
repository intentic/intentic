<!-- Domain-agnostic, read-only DAG renderer: dagre positions nodes, Vue Flow pans/zooms. -->
<script setup lang="ts" generic="T">
import { VueFlow, BaseEdge, Handle, Position } from "@xyflow/vue";
import type { Edge, Node, VueFlowInstance } from "@xyflow/vue";
import "@xyflow/vue/base.css";
import "./flowCanvas.css";
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from "vue";
import { useDevice } from "../../composables/useDevice.js";
import { type DagEdge, type DagExtent, type DagNode, type DagPoint, laneKey, lanePath, layoutDag, layoutSignature, smoothPath } from "./dagLayout.js";

const {
    nodes,
    edges,
    nodeWidth = 208,
    nodeHeight = 64,
    direction = `LR`,
    magnify = true,
    minZoom = 0.4,
    readableZoom,
    edgeShape = `curve`,
    rankSep,
    nodeSep,
    fitAlign = `center`,
    fitPadding,
    touchPan = false,
    wheelZoom = true,
    wrapAt,
} = defineProps<{
    nodes: readonly DagNode<T>[];
    edges: readonly DagEdge[];
    // Layout box for a node without its own DagNode.width/.height.
    nodeWidth?: number;
    nodeHeight?: number;
    direction?: `LR` | `TB`;
    // Farthest the reader can zoom out by hand; also bounds `fitAll`.
    minZoom?: number;
    // Below this zoom, shows the graph's leading edge at this size instead of shrinking; undefined always fits.
    readableZoom?: number;
    // Scales an undersized graph to fill the viewport; disable on a full page, since fitView scales both axes.
    magnify?: boolean;
    // `curve` for an undirected relation graph, one bezier from handle to handle; a layered pipeline with a reading order
    // routes its edges through the gutters, around the cards between, as right angles (`elbow`) or as S-curves that
    // sweep across each gutter (`smooth`).
    edgeShape?: `curve` | `elbow` | `smooth`;
    // Spacing between columns, and cards within one; unset for the roomy default, tighter for row-list cards.
    rankSep?: number;
    nodeSep?: number;
    // Where the picture stands top to bottom: `start` pins it to the top, for shallow bands; `center` centres one that
    // fits. Side to side it is always centred when it fits.
    fitAlign?: `center` | `start`;
    // Inset around the fitted picture as a fraction of the frame; `{x,y}` sets horizontal/vertical separately.
    fitPadding?: number | { readonly x: number; readonly y: number };
    // Whether a finger may pan and pinch the graph. Off by default: on a phone a graph sits in a scrolling page, and
    // d3-zoom claiming the touch would stop the page under it from scrolling. A full-pane host turns it on.
    touchPan?: boolean;
    // Whether the wheel zooms the graph. Off for a graph drawn whole inside a page that scrolls, where the wheel must go
    // on scrolling the page rather than stop dead on the picture; a pinch, or the wheel with Ctrl held, still zooms.
    wheelZoom?: boolean;
    // Top to bottom, the widest a row may be before its cards wrap onto another line (see DagLayoutOptions.wrapAt).
    wrapAt?: number;
}>();

// The picture's box in graph units, lines beside the cards included, whenever the layout places it anew: a host sizing
// its frame to the graph reads it here rather than working the layout out a second time.
const emit = defineEmits<{ placed: [extent: DagExtent] }>();

// Which node is selected; re-clicking the selected node clears it.
const selectedId = defineModel<string | undefined>();

defineSlots<{
    node(props: { node: DagNode<T>; selected: boolean }): unknown;
    // Drawn over the canvas; caller positions it (root is `relative`). Passes `fitAll` so a control can reach the
    // viewport without a generic component ref.
    overlay(props: { fitAll: () => void }): unknown;
}>();

// Unique per instance: Vue Flow names its DOM ids by it, and two graphs may share a page.
const flowId = useId();

// A mouse always gets the gestures; a coarse pointer only where the host asked (touchPan). With every gesture off,
// Vue Flow's zoom filter declines the touch and the browser scrolls the page instead.
const { coarse } = useDevice();
const gestures = computed(() => touchPan || !coarse.value);

// Single source for layout inputs; positions, lanes, and the refit signature must all read the same spacing.
const spacing = computed(() => ({
    direction,
    nodeWidth,
    nodeHeight,
    ...(rankSep !== undefined ? { rankSep } : {}),
    ...(nodeSep !== undefined ? { nodeSep } : {}),
}));
const layoutOptions = computed(() => (wrapAt === undefined ? spacing.value : { ...spacing.value, wrapAt }));

// Everything that places a node; a change to anything else, like a selection dimming half the graph, keeps the layout.
const signature = computed(() => layoutSignature(nodes as readonly DagNode<never>[], edges, layoutOptions.value));

// One layout run per placing change, since a run costs hundreds of milliseconds on a hundred-node graph; nodes read
// positions from it, edges read lanes.
const placement = shallowRef(layoutDag(nodes as readonly DagNode<never>[], edges, layoutOptions.value));
watch(signature, () => {
    placement.value = layoutDag(nodes as readonly DagNode<never>[], edges, layoutOptions.value);
});
watch(placement, (placed) => emit(`placed`, placed.extent), { immediate: true });

type CardNode = Node<DagNode<T> & Record<string, unknown>, `card`>;
type LaneEdge = Edge<{ lane: readonly DagPoint[] }>;

const flowNodes = computed<CardNode[]>(() =>
    nodes.map((node) => ({
        id: node.id,
        type: `card`,
        position: placement.value.nodes.get(node.id) ?? { x: 0, y: 0 },
        data: { ...node },
        style: { width: `${node.width ?? nodeWidth}px`, height: `${node.height ?? nodeHeight}px` },
    })),
);

const flowEdges = computed<LaneEdge[]>(() => {
    const ids = new Set(nodes.map((node) => node.id));
    const seen = new Map<string, number>();
    return edges
        .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
        .map((edge) => {
            const baseId = `${edge.from}>${edge.to}${edge.kind !== undefined ? `:${edge.kind}` : ``}`;
            const count = seen.get(baseId) ?? 0;
            seen.set(baseId, count + 1);
            return {
                id: count === 0 ? baseId : `${baseId}#${count}`,
                source: edge.from,
                target: edge.to,
                type: edgeShape === `curve` ? `default` : `lane`,
                data: { lane: placement.value.lanes.get(laneKey(edge.from, edge.to)) ?? [] },
                class: [
                    edge.accent !== undefined ? `${edge.accent} dag-accent` : ``,
                    edge.dashed === true ? `dag-dashed` : ``,
                    edge.dimmed === true ? `dag-dimmed` : ``,
                ]
                    .filter((cls) => cls !== ``)
                    .join(` `),
            };
        });
});

const sourcePosition = computed(() => (direction === `LR` ? Position.Right : Position.Bottom));
const targetPosition = computed(() => (direction === `LR` ? Position.Left : Position.Top));

// Picture's bounding box in graph units, cards and the lines run beside them, as the layout placed them, since that (not node count)
// decides whether a fit stays legible.
const extent = computed(() => placement.value.extent);

// Refits on a graph swap (patch, not remount), keyed on the layout signature, not node count.
// Undefined fit is Vue Flow's own default; the capped fit's padding matches DagEditor's, for consistent sizing.
const PADDING = 0.08;
const padOf = (): { x: number; y: number } => {
    const value = fitPadding ?? PADDING;
    return typeof value === `number` ? { x: value, y: value } : value;
};
// Vue Flow reads a bare number as pixels.
const percent = (share: number): `${number}%` => `${share * 100}%`;
// Zoom below which fitting the whole graph isn't worth it; kept under the readable floor for the clamped view.
const LEGIBLE_FIT = 0.45;
const FIT = computed(() => {
    const pad = padOf();
    return magnify ? undefined : { padding: { x: percent(pad.x), y: percent(pad.y) }, maxZoom: 1 };
});

const flow = shallowRef<VueFlowInstance<CardNode, LaneEdge>>();
const root = ref<HTMLElement>();

// Blocks refitting once the reader has panned; `@move-start` fires only for a user transform, not our own fits.
let held = false;
const hold = (): void => {
    held = true;
};

// Applies the fit `readableZoom` describes, picking clamp vs. full fit from an estimate that mirrors Vue Flow's own
// zoom arithmetic.
const applyFit = (store: VueFlowInstance<CardNode, LaneEdge>, frame: { readonly width: number; readonly height: number }): void => {
    const pad = padOf();
    if (readableZoom === undefined) {
        void store.fitView(FIT.value);
        return;
    }
    // Frame may have no size yet; the plain fit waits for one, and the resize observer retries.
    const box = extent.value;
    if (frame.width === 0 || frame.height === 0) {
        void store.fitView(FIT.value);
        return;
    }
    const fitted = Math.min((frame.width * (1 - 2 * pad.x)) / box.width, (frame.height * (1 - 2 * pad.y)) / box.height, magnify ? 2 : 1);
    // A picture that fits its frame is centred in it. One longer than the frame, the way it reads, starts at its leading
    // edge, where its first column or row is.
    const start = (size: number, room: number, inset: number): number => (size < room * (1 - 2 * inset) ? (room - size) / 2 : room * inset);
    const top = (height: number): number => {
        if (fitAlign === `start`) {
            return frame.height * pad.y;
        }
        // Columns taller than the frame stay on their middle, where the lines between them run.
        return direction === `TB` ? start(height, frame.height, pad.y) : (frame.height - height) / 2;
    };
    const place = (zoom: number): void => {
        void store.setViewport({
            x: start(box.width * zoom, frame.width, pad.x) - box.x * zoom,
            y: top(box.height * zoom) - box.y * zoom,
            zoom,
        });
    };
    // Skips fitView, which always centers vertically; placed manually to pin the leading edge at the top inset.
    if (fitAlign === `start`) {
        place(fitted >= Math.min(readableZoom, LEGIBLE_FIT) ? Math.min(fitted, 1) : readableZoom);
        return;
    }
    // The floor picks the clamped zoom; a lower bound decides whether to clamp at all, keeping legible fits full.
    if (fitted >= Math.min(readableZoom, LEGIBLE_FIT)) {
        if (typeof fitPadding === `object`) {
            place(Math.min(fitted, 1));
            return;
        }
        void store.fitView(FIT.value);
        return;
    }
    place(readableZoom);
};

// Fits the whole graph regardless of `readableZoom`: an explicit request to trade legibility for seeing everything at
// once.
const fitAll = (): void => {
    const pad = padOf();
    void flow.value?.fitView({ padding: percent(Math.max(pad.x, pad.y)), maxZoom: 1 });
};

// A toolbar of the caller's own, outside the canvas, reaches it through a template ref; one drawn over the canvas has
// it from the overlay slot.
defineExpose({ fitAll });

// Single entry point back to a fitted view; guards the reader's own pan so nothing else re-fits over it.
const refit = (): void => {
    const store = flow.value;
    const element = root.value;
    if (store === undefined || element === undefined || held) {
        return;
    }
    applyFit(store, { width: element.clientWidth, height: element.clientHeight });
};

watch(
    signature,
    () => {
        // A new graph replaces whatever the reader had panned to, so the pan hold is released and the graph refit.
        held = false;
        refit();
    },
    // After the new graph reached Vue Flow, whose own fit then waits for its cards' boxes.
    { flush: `post` },
);

// The first fit is ours too, not the `fit-view` prop's: only applyFit knows the readable zoom.
const onReady = (instance: VueFlowInstance<CardNode, LaneEdge>): void => {
    flow.value = instance;
    refit();
};

// Also refits on resize: a fit is valid only for its measured frame. On the next frame rather than inside the observer's
// callback: by then Vue Flow's own observer has put the new size in the store, whichever of the two ran first, and the
// viewport is written with the next frame instead of laying the page out again under the observers still to run.
let observer: ResizeObserver | undefined;
let refitFrame = 0;
const stopObserving = (): void => {
    observer?.disconnect();
    if (refitFrame !== 0) {
        cancelAnimationFrame(refitFrame);
        refitFrame = 0;
    }
};
onBeforeUnmount(stopObserving);
watch(root, (element) => {
    stopObserving();
    if (element === undefined) {
        return;
    }
    observer = new ResizeObserver(() => {
        if (refitFrame === 0) {
            refitFrame = requestAnimationFrame(() => {
                refitFrame = 0;
                refit();
            });
        }
    });
    observer.observe(element);
});

const toggle = (id: string): void => {
    selectedId.value = selectedId.value === id ? undefined : id;
};
</script>

<template>
    <div ref="root" class="relative h-full w-full">
        <!-- `elements-selectable` must stay true: Vue Flow gates pointer events on it, and with it false, clicks, hover, and tooltips inside #node all go dead. -->
        <VueFlow
            :id="flowId"
            class="dag-graph h-full w-full text-subtle"
            :nodes="flowNodes"
            :edges="flowEdges"
            :min-zoom="minZoom"
            :max-zoom="2"
            :nodes-draggable="false"
            :nodes-connectable="false"
            :elements-selectable="true"
            :delete-key-code="null"
            :zoom-on-double-click="false"
            :pan-on-drag="gestures"
            :zoom-on-pinch="gestures"
            :zoom-on-scroll="gestures && wheelZoom"
            :pan-on-scroll="false"
            :pro-options="{ hideAttribution: true }"
            @init="onReady"
            @nodes-initialized="refit()"
            @move-start="hold()"
        >
            <!-- Routed through the layout's own lanes (see lanePath), not straight between the two endpoints; `elbow` and `smooth` only. -->
            <template #edge-lane="edge">
                <BaseEdge
                    :id="edge.id"
                    :path="
                        edgeShape === `smooth`
                            ? smoothPath({ x: edge.sourceX, y: edge.sourceY }, { x: edge.targetX, y: edge.targetY }, edge.data?.lane ?? [], rankSep, direction)
                            : lanePath({ x: edge.sourceX, y: edge.sourceY }, { x: edge.targetX, y: edge.targetY }, edge.data?.lane ?? [], undefined, direction)
                    "
                />
            </template>
            <template #node-card="{ data }">
                <!-- A div with role=button, not a <button>: cards carry their own links (a job's page on its forge), and interactive content inside a button is invalid HTML. -->
                <!-- `cursor-default` is what the button gave: the card takes a click, but only a link inside it should wear the hand. -->
                <div
                    role="button"
                    tabindex="0"
                    v-tooltip.top="data.tooltip"
                    class="relative block h-full w-full cursor-default overflow-hidden rounded-md border bg-canvas text-left transition-colors"
                    :class="data.id === selectedId ? `border-link ring-1 ring-link` : `border-line hover:border-line-strong`"
                    @click="toggle(data.id)"
                    @keydown.enter.prevent="toggle(data.id)"
                    @keydown.space.prevent="toggle(data.id)"
                >
                    <Handle type="target" :position="targetPosition" />
                    <!-- Fades the interior only, not the card: opacity on the card itself would let an edge behind it show through as a strikethrough. -->
                    <div class="h-full w-full transition-opacity" :class="data.dimmed === true ? `opacity-45` : ``">
                        <slot name="node" :node="data" :selected="data.id === selectedId" />
                    </div>
                    <Handle type="source" :position="sourcePosition" />
                </div>
            </template>
        </VueFlow>
        <slot name="overlay" :fit-all="fitAll" />
    </div>
</template>

<style>
.dag-graph .vue-flow__edge-path {
    stroke: currentColor;
    stroke-opacity: 0.45;
    stroke-width: 1.5;
}
.dag-graph .vue-flow__edge.dag-accent .vue-flow__edge-path {
    stroke-opacity: 1;
}
.dag-graph .vue-flow__edge.dag-dashed .vue-flow__edge-path {
    stroke-dasharray: 6 4;
}
.dag-graph .vue-flow__edge.dag-dimmed {
    opacity: 0.35;
}
.dag-graph .vue-flow__handle {
    height: 1px;
    width: 1px;
    min-height: 0;
    min-width: 0;
    border: none;
    background: transparent;
    pointer-events: none;
}
</style>
