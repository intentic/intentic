<!-- The computers with nothing to list, a line each instead of a card each: its name, why it cannot take a run when it
     cannot, and the way to run something on it. -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";
import { blockWords, placeGlyph } from "./apps/appWords";
import { APPS_STATE } from "./apps/useNativeApps";
import RunHere from "./RunHere.vue";
import type { RunLane } from "./runLanes";

const t = useT();

const { lanes } = defineProps<{ lanes: readonly RunLane[]; showRepo: boolean }>();

const apps = inject(APPS_STATE, undefined);

// Why it takes no run, and how many apps wait for it by name; a computer that can take one says nothing about itself.
const wordsOf = (lane: RunLane): string => {
    if (lane.block === undefined) {
        return ``;
    }
    const waiting = lane.idle.length;
    return [blockWords(lane.block), ...(waiting === 0 ? [] : [t(`run.view.waiting`, { count: waiting }, waiting)])].join(` · `);
};
</script>

<template>
    <RowGroup :label="t(`run.view.otherComputers`)">
        <Row v-for="lane in lanes" :key="lane.place" :icon="placeGlyph(lane.place, apps)" :title="lane.place" :data-run-quiet="lane.place">
            <template v-if="lane.block !== undefined" #meta>{{ wordsOf(lane) }}</template>
            <template #control><RunHere :lane="lane" :show-repo="showRepo" /></template>
        </Row>
    </RowGroup>
</template>
