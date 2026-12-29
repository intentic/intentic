<!-- Editable counterpart to <DagGraph>; both share dagLayout.ts so they draw the same graph. -->
<script setup lang="ts" generic="T">
import { ConnectionMode, Handle, Panel, Position, VueFlow } from "@xyflow/vue";
import type { Connection, Edge, Node, VueFlowInstance } from "@xyflow/vue";
import "@xyflow/vue/base.css";
import { type ComponentPublicInstance, computed, onBeforeUnmount, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import { type DagEdge, type DagNode, layoutDag, layoutSignature } from "./dagLayout.js";
import Icon from "../primitives/Icon.vue";
import { useT } from "../../i18n/index.js";

const t = useT();

const {
    nodes,
    edges,
    nodeWidth = 208,
    nodeHeight = 64,
    direction = `LR`,
    addLabel,
} = defineProps<{
    nodes: readonly DagNode<T>[];
    edges: readonly DagEdge[];
    // dagre lays out fixed-size nodes; the card wrapper is sized to exactly these.
    nodeWidth?: number;
    nodeHeight?: number;
    direction?: `LR` | `TB`;
    // Tooltip on each node's add button; absent means no button, since adding is the caller's fact, not ours.
    addLabel?: string;
}>();

// Which node is selected; re-clicking clears it. Shared model with DagGraph, so a selection carries over.
const selectedId = defineModel<string | undefined>();

const emit = defineEmits<{
    // A new dependency from dragging a handle; Vue Flow guarantees both ids exist but not that it's acyclic.
    connect: [from: string, to: string];
    // An edge the reader picked. Deleting or re-typing it is the caller's business: this only says which.
    selectEdge: [from: string, to: string];
    // The add button on a node's trailing handle: "give me a new node downstream of this one".
    add: [from: string];
}>();

defineSlots<{ node(props: { node: DagNode<T>; selected: boolean }): unknown }>();

// Vue Flow names its DOM ids by it: unique per instance so two graphs can share a page.
const flowId = useId();

// Kept locally, not modelled: an edge selection is transient, unlike a node selection which drives an inspector.
const pickedEdge = ref<string>();

const signature = computed(() => layoutSignature(nodes as readonly DagNode<never>[], edges, { direction, nodeWidth, nodeHeight }));
const placement = shallowRef(layoutDag(nodes as readonly DagNode<never>[], edges, { direction, nodeWidth, nodeHeight }));
watch(signature, () => {
    placement.value = layoutDag(nodes as readonly DagNode<never>[], edges, { direction, nodeWidth, nodeHeight });
});

type CardNode = Node<DagNode<T> & Record<string, unknown>, `card`>;

const flowNodes = computed<CardNode[]>(() =>
    nodes.map((node) => ({
        id: node.id,
        type: `card`,
        position: placement.value.nodes.get(node.id) ?? { x: 0, y: 0 },
        data: { ...node },
        style: { width: `${node.width ?? nodeWidth}px`, height: `${node.height ?? nodeHeight}px` },
    })),
);

const flowEdges = computed<Edge[]>(() => {
    const ids = new Set(nodes.map((node) => node.id));
    const seen = new Map<string, number>();
    return edges
        .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
        .map((edge) => {
            const baseId = `${edge.from}>${edge.to}${edge.kind !== undefined ? `:${edge.kind}` : ``}`;
            const count = seen.get(baseId) ?? 0;
            seen.set(baseId, count + 1);
            const id = count === 0 ? baseId : `${baseId}#${count}`;
            return {
                id,
                source: edge.from,
                target: edge.to,
                // Fatter than DagGraph's: a 1.5px stroke is too thin to click, so `interactionWidth` adds an invisible hit
                // area.
                interactionWidth: 20,
                class: [
                    edge.accent !== undefined ? `${edge.accent} dag-accent` : ``,
                    edge.dashed === true ? `dag-dashed` : ``,
                    edge.dimmed === true ? `dag-dimmed` : ``,
                    pickedEdge.value === id ? `dag-picked` : ``,
                ]
                    .filter((cls) => cls !== ``)
                    .join(` `),
            };
        });
});

const sourcePosition = computed(() => (direction === `LR` ? Position.Right : Position.Bottom));
const targetPosition = computed(() => (direction === `LR` ? Position.Left : Position.Top));

// Caps fit at 1x so a small graph sits at natural size instead of being magnified to fill this much larger canvas
// — the opposite of DagGraph, whose callers give it only a short band.
// `padding` is a share of the viewport per side; 8% leaves room to breathe without shrinking labels illegible.
const FIT = { padding: `8%`, maxZoom: 1 } as const;

const flow = shallowRef<VueFlowInstance<CardNode>>();
const canvas = useTemplateRef<ComponentPublicInstance>(`canvas`);

// `@move-start` fires only on a real gesture; once held, nothing auto-fits over where the reader panned to.
let held = false;
const hold = (): void => {
    held = true;
};

const refit = (): void => {
    if (held) {
        return;
    }
    void flow.value?.fitView(FIT);
};

let observer: ResizeObserver | undefined;
let refitFrame = 0;
onBeforeUnmount(() => {
    observer?.disconnect();
    if (refitFrame !== 0) {
        cancelAnimationFrame(refitFrame);
        refitFrame = 0;
    }
});

// Refits on a real layout change (keyed on signature, not node count), and releases any hold: an edit changes the
// picture, so a new node landing outside the viewport must not look like the click did nothing.
watch(
    signature,
    () => {
        held = false;
        refit();
    },
    { flush: `post` },
);

// Fits on ready, on `nodes-initialized`, and when the canvas changes size, as it does when the inspector opens.
const onReady = (instance: VueFlowInstance<CardNode>): void => {
    flow.value = instance;
    refit();
    const element = canvas.value?.$el;
    if (element instanceof Element) {
        observer?.disconnect();
        observer = new ResizeObserver(() => {
            if (refitFrame === 0) {
                refitFrame = requestAnimationFrame(() => {
                    refitFrame = 0;
                    refit();
                });
            }
        });
        observer.observe(element);
    }
};

const toggle = (id: string): void => {
    pickedEdge.value = undefined;
    selectedId.value = selectedId.value === id ? undefined : id;
};

const onConnect = (connection: Connection): void => {
    if (connection.source !== connection.target) {
        emit(`connect`, connection.source, connection.target);
    }
};

const onEdgeClick = (edge: Edge): void => {
    pickedEdge.value = edge.id;
    emit(`selectEdge`, edge.source, edge.target);
};

// Clicking empty canvas clears both selections — the only way to close an inspector without hunting for an ×.
const onPaneClick = (): void => {
    pickedEdge.value = undefined;
    selectedId.value = undefined;
};

// Fit is the only button needed: Vue Flow already gives wheel/pinch zoom and drag-to-pan for free.
// Clears any manual pan hold so subsequent container resizes keep the graph fitted again.
const fit = (): void => {
    held = false;
    void flow.value?.fitView(FIT);
};
</script>

<template>
    <!-- `Loose`: a drag may start and end on either handle of a card. -->
    <VueFlow
        :id="flowId"
        ref="canvas"
        class="dag-editor h-full w-full text-subtle"
        :nodes="flowNodes"
        :edges="flowEdges"
        :min-zoom="0.4"
        :max-zoom="2"
        :nodes-draggable="false"
        :nodes-connectable="true"
        :elements-selectable="true"
        :delete-key-code="null"
        :zoom-on-double-click="false"
        :connection-mode="ConnectionMode.Loose"
        :connection-radius="30"
        :pro-options="{ hideAttribution: true }"
        @init="onReady"
        @nodes-initialized="refit()"
        @move-start="hold()"
        @connect="onConnect"
        @edge-click="onEdgeClick($event.edge)"
        @pane-click="onPaneClick"
    >
        <template #node-card="{ data }">
            <div
                class="group/node relative h-full w-full rounded-md border bg-canvas text-left transition-[colors,opacity]"
                :class="[
                    data.id === selectedId ? `border-link ring-1 ring-link` : `border-line hover:border-line-strong`,
                    data.dimmed === true ? `opacity-30` : ``,
                ]"
            >
                <!-- The node frame owns the rounded clipping context for slotted descendants. -->
                <button
                    type="button"
                    v-tooltip.top="data.tooltip"
                    class="relative block h-full w-full overflow-hidden rounded-[calc(var(--radius-md)-1px)] text-left"
                    @click="toggle(data.id)"
                >
                    <slot name="node" :node="data" :selected="data.id === selectedId" />
                </button>
                <Handle type="target" :position="targetPosition" class="dag-editor-handle" />
                <Handle type="source" :position="sourcePosition" class="dag-editor-handle" />
                <!-- Graph action colour provides the required control-boundary contrast. -->
                <button
                    v-if="addLabel !== undefined"
                    type="button"
                    v-tooltip.top="addLabel"
                    :aria-label="addLabel"
                    class="absolute z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-link bg-card text-2xs text-link opacity-0 shadow-sm transition hover:bg-link hover:text-fill-content focus-visible:opacity-100 group-hover/node:opacity-100"
                    :class="direction === `LR` ? `-right-3 top-1/2 -translate-y-1/2` : `-bottom-3 left-1/2 -translate-x-1/2`"
                    @click.stop="emit(`add`, data.id)"
                >
                    <Icon name="plus" />
                </button>
            </div>
        </template>

        <Panel position="bottom-right">
            <!-- `rounded-sm`, not `rounded-md`: this theme sets --radius-sm to 0.375rem and --radius-md to 0.5rem. -->
            <button
                type="button"
                v-tooltip.top="t(`ui.dagEditor.fitGraph`)"
                :aria-label="t(`ui.dagEditor.fitGraph`)"
                class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-sm border border-line bg-canvas text-[0.625rem] text-subtle hover:border-line-strong hover:text-content"
                @click="fit()"
            >
                <Icon name="expand" />
            </button>
        </Panel>
    </VueFlow>
</template>

<style>
/* Matches DagGraph's edge chrome, plus two states unique here: a picked edge, and a grabbable handle. */
/* Each edge is an svg in a box with no width of its own; capped to it (base.css), the svg is 0 wide and draws nothing. */
.dag-editor .vue-flow__edges svg {
    max-width: none;
}
.dag-editor .vue-flow__edge-path {
    stroke: currentColor;
    stroke-opacity: 0.45;
    stroke-width: 1.5;
}
.dag-editor .vue-flow__edge.dag-accent .vue-flow__edge-path {
    stroke-opacity: 1;
}
.dag-editor .vue-flow__edge.dag-dashed .vue-flow__edge-path {
    stroke-dasharray: 6 4;
}
.dag-editor .vue-flow__edge.dag-dimmed {
    opacity: 0.15;
}
.dag-editor .vue-flow__edge:hover .vue-flow__edge-path {
    stroke-opacity: 1;
}
.dag-editor .vue-flow__edge.dag-picked .vue-flow__edge-path {
    stroke: var(--color-link);
    stroke-opacity: 1;
    stroke-width: 2;
}
/* DagEditor handles appear on hover; DagGraph handles remain inert. */
.dag-editor .vue-flow__handle {
    height: 8px;
    width: 8px;
    min-height: 0;
    min-width: 0;
    border: none;
    background: var(--color-subtle);
    box-shadow: 0 0 0 2px var(--color-canvas);
    opacity: 0;
    transition:
        opacity var(--motion-hover),
        background-color var(--motion-hover);
}
.dag-editor .group\/node:hover .vue-flow__handle,
.dag-editor .vue-flow__handle.connectionindicator:hover {
    opacity: 1;
}
/* Turns the colour an edge will be drawn in on hover — the only preview of the gesture before dragging starts. */
.dag-editor .vue-flow__handle.connectionindicator:hover {
    background: var(--color-link);
}
.dag-editor .vue-flow__connectionline path {
    stroke: var(--color-link);
    stroke-width: 2;
}
/* Shows the canvas's extent so panning reads as movement; a gradient stands in for a background package. */
.dag-editor .vue-flow__pane {
    background-image: radial-gradient(circle, var(--color-line) 1px, transparent 1px);
    background-size: 18px 18px;
}
</style>
