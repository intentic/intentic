<!-- A folder's rows on the phone, the ones in sight and no others: one of 1,500 files took a slow phone three seconds to
     open with all of them drawn. Its own component, so a scroll draws the rows it brings in and nothing around them. -->
<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { useUniformRows } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import PhoneFileRow from "./PhoneFileRow.vue";

const { nodes, scroller, arrivingOf } = defineProps<{
    nodes: readonly WorkspaceTreeEntry[];
    /** What the rows scroll in; undefined until it is on the page. */
    scroller: HTMLElement | undefined;
    arrivingOf: (path: string) => `coming` | `failed` | undefined;
}>();
const emit = defineEmits<{ open: [node: WorkspaceTreeEntry]; more: [node: WorkspaceTreeEntry, from: HTMLElement] }>();

// PhoneFileRow's `min-h-12`, until one is drawn and measured.
const ROW_PX = 48;
const rowsEl = ref<HTMLElement>();
const { first, last, holder, onScroll } = useUniformRows(
    computed(() => scroller),
    rowsEl,
    () => nodes.length,
    ROW_PX,
);
const inSight = computed(() => nodes.slice(first.value, last.value));
watch(
    () => scroller,
    (el, _before, onCleanup) => {
        el?.addEventListener(`scroll`, onScroll, { passive: true });
        onCleanup(() => el?.removeEventListener(`scroll`, onScroll));
    },
    { immediate: true },
);
</script>

<template>
    <div ref="rowsEl" :style="holder">
        <PhoneFileRow
            v-for="node in inSight"
            :key="node.path"
            v-memo="[node, arrivingOf(node.path)]"
            :node="node"
            :arriving="arrivingOf(node.path)"
            @open="emit(`open`, node)"
            @more="(from) => emit(`more`, node, from)"
        />
    </div>
</template>
