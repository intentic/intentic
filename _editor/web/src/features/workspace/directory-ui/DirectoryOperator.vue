<script setup lang="ts">
import { recall, remember, SegmentedControl, Stage } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import { useDirectoryTabs } from "../../../models/workspace/tabs/useDirectoryTabs";
import ExtensionView from "../../../core-views/ExtensionView.vue";

// In-tree management surface for a repo directory: renders whichever directory-surface extension views the
// repo activates (directoryTabs.ts picks and orders them), switching between them when there's more than one. Empty
// when the repo has no such markers. The dev-server preview lives in the rail's Preview area, not here.

const { dir, view } = defineProps<{ dir: string; view?: string | undefined }>();
const { tabsFor } = useDirectoryTabs();

// One activation per directory-surface view, not per extension: an extension can register several (e.g. Apps +
// Dependencies).
const activations = computed(() => tabsFor(dir));

// Falls back to the first activation, so a single-panel directory needs no selection, and a vanished choice lands on
// what remains.
const activeId = ref<string>();
const pickedId = (): string => `directory.${dir}`;
// A caller that named a tab gets it, including when the panel was already open on another one; re-selecting by hand
// afterwards wins, since that writes the same ref. Unnamed, a directory opens on the tab last picked in it.
watch(
    [() => dir, () => view],
    ([, named]) => {
        const kept = recall(pickedId(), `place`);
        activeId.value = named ?? (typeof kept === `string` ? kept : undefined);
    },
    { immediate: true },
);
const active = computed(() => activations.value.find(({ extension }) => extension.id === activeId.value) ?? activations.value[0]);
const options = computed(() => activations.value.map(({ extension }) => ({ label: extension.label, value: extension.id })));
const selected = computed<string>({
    get: () => active.value?.extension.id ?? ``,
    set: (id) => {
        activeId.value = id;
        remember(pickedId(), `place`, id);
    },
});
</script>

<template>
    <div v-if="active" class="flex h-full min-h-0 flex-col">
        <!-- Each activation is a view of its own, so they are tabs, and the strip is the bar: its line is the bar's foot. -->
        <!-- Seven tabs outgrow a split pane's width; the strip scrolls rather than clipping the last of them. -->
        <SegmentedControl v-if="activations.length > 1" v-model="selected" size="xs" variant="underline" :options="options" class="min-h-8 shrink-0 px-3" />
        <Stage :at="selected" class="min-h-0 flex-1" view="h-full overflow-auto">
            <ExtensionView :extension="active.extension" :activation="active.activation" />
        </Stage>
    </div>
</template>
