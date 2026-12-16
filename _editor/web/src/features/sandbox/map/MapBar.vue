<!-- The map's one line, kept in view while the drawing scrolls: what the focus means (its slot, the caption; the hint
     until something is in focus), and how much the drawing shows. The same whatever the sandbox holds, so it is drawn for
     real by the map and by the outline that stands in while the map's code is on its way (MapOutline.vue). -->
<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MapHint from "./MapHint.vue";
import { useMapView } from "./mapView";

const t = useT();
const { view, setView } = useMapView();
const views = computed(() => [
    { label: t(`sandbox.sandboxMap.viewCompact`), value: `compact` as const },
    { label: t(`sandbox.sandboxMap.viewDetailed`), value: `detailed` as const },
]);
</script>

<template>
    <div class="sticky top-0 z-10 -mx-1 flex min-w-0 items-center gap-3 bg-canvas px-1 py-1">
        <!-- One line high whatever it says, so a focus never moves the map under the pointer. -->
        <div class="flex h-9 min-w-0 flex-1 items-center gap-2.5" aria-live="polite">
            <slot><MapHint /></slot>
        </div>
        <SegmentedControl class="shrink-0" size="xs" :model-value="view" :options="views" :aria-label="t(`sandbox.sandboxMap.viewLabel`)" @update:model-value="setView" />
    </div>
</template>
