<script setup lang="ts">
import { DisclosureRow, Notice, Row, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { computed, ref } from "vue";
import { useSavings } from "../../usage/useSavings";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import MeasurementPanel from "../models/MeasurementPanel.vue";
import ResultChip from "../models/ResultChip.vue";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import CodeSearchExplainer from "./explainers/CodeSearchExplainer.vue";
import { type ResultTable, tableOf } from "../models/experimentReadings";
import { useT } from "@intentic/ui/i18n";

// The project map, handed to the agent before there's a question. Simple draws the switch with one chip of what it
// measured; Advanced gives that finding a row of its own, which opens to the table.

const t = useT();
const level = useDetailLevel(`code-search`);
const advanced = computed(() => level.value === `advanced`);

const { settings, patch, refusal } = useSandboxSettings();
const { savings } = useSavings({});

const effectOpen = ref(false);
const mapTable = computed<ResultTable | undefined>(() => tableOf(savings.value?.map));
</script>

<template>
    <RowGroup data-setting="agent-code-search" :label="t(`sandbox.agentCodeSearch.codeSearch`)">
        <template #info><CodeSearchExplainer /></template>
        <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentCodeSearch.codeSearch`)" /></template>
        <!-- Answers "what is this and where am I in it" before the agent searches for anything. -->
        <!-- `spine` hangs the measurement block off this row's name rather than the group's edge. -->
        <Row spine icon="sitemap" :title="t(`sandbox.agentCodeSearch.projectMap`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.workspaceMap ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ workspaceMap: value })"
                />
            </template>
            <template v-if="settings?.workspaceMap === true && !advanced" #below><ResultChip :table="mapTable" /></template>
        </Row>
        <DisclosureRow v-if="settings?.workspaceMap === true && advanced" v-model:open="effectOpen" icon="usage" :title="t(`sandbox.measurementPanel.effect`)">
            <template #meta><ResultChip :table="mapTable" /></template>
            <template #below>
                <MeasurementPanel :table="mapTable" :on-label="t(`sandbox.agentCodeSearch.withMap`)" :off-label="t(`sandbox.measurementPanel.without`)" />
            </template>
        </DisclosureRow>

        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
