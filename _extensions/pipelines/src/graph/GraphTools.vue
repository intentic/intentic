<!-- What a reader does with a job graph: which way it runs, and the whole of it back in sight. In a strip over the graph
(PipelineDagGraph.vue), or in the side panel's bar for the graph that is the tab (PipelineRunSide.vue). -->
<script setup lang="ts">
import { Icon, SegmentedControl, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { useGraphLayout } from "./graphLayout";
import { t } from "../i18n.js";

const { held = false } = defineProps<{
    // The layout is held by the room there is, so there is no switch to draw.
    held?: boolean;
}>();
const emit = defineEmits<{ fit: [] }>();

const layout = useGraphLayout();
// The shape of each layout is its icon; the word says which, the tip which way it reads.
const options = computed(() => [
    {
        label: t(`pipelineDagGraph.columns`),
        value: `columns` as const,
        icon: `flow-columns` as const,
        title: { title: t(`pipelineDagGraph.leftToRight`) },
    },
    { label: t(`pipelineDagGraph.rows`), value: `rows` as const, icon: `flow-rows` as const, title: { title: t(`pipelineDagGraph.topToBottom`) } },
]);
</script>

<template>
    <SegmentedControl v-if="!held" v-model="layout" :options="options" size="xs" :aria-label="t(`pipelineDagGraph.layout`)" />
    <div class="ml-auto flex shrink-0 items-center gap-px">
        <button
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`pipelineDagGraph.fit`)"
            v-tooltip.bottom="t(`pipelineDagGraph.fitAll`)"
            @click="emit(`fit`)"
        >
            <Icon name="collapse-all" class="text-sm" />
        </button>
        <slot />
    </div>
</template>
