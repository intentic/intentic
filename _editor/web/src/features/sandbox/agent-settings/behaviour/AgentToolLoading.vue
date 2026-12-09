<script setup lang="ts">
import { Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import ToggleSwitch from "primevue/toggleswitch";
import { computed } from "vue";
import { useSavings } from "../../usage/useSavings";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { asPercent } from "../models/numberInputs";
import MeasurementPanel from "../models/MeasurementPanel.vue";
import ResultChip from "../models/ResultChip.vue";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import TokenSavingsExplainer from "./explainers/TokenSavingsExplainer.vue";
import { type ResultTable, tableOf } from "../models/experimentReadings";
import { useT } from "@intentic/ui/i18n";

// What every request of a turn carries before the agent's own words, and so what every call of it pays again. Five
// switches: connected tools' descriptions kept out until the agent looks one up; the instructions kept identical
// between turns so the provider's cache holds them, with what moves between turns said on the message instead; a
// large conversation whose cache already expired resumed with older tool output cleared, when re-reading it is paid in
// full anyway; Intentic's own tools cut to the few every turn reaches for, the rest looked up like a connected one; and
// the instructions about rarely used capabilities cut to a line each, the rest read from the intentic skill. Each
// measured like the other composing settings: a share of conversations runs without it, and the table says what it costs. Simple says each one's finding as a chip; Advanced draws the tables and the comparison groups.

const t = useT();
const level = useDetailLevel(`token-savings`);
const advanced = computed(() => level.value === `advanced`);

const { settings, patch, refusal } = useSandboxSettings();
const { savings } = useSavings({});

// Whole conversations: switching mid-conversation would rewrite the prompt the provider's cache holds.
const holdoutPercent = computed<number>(() => asPercent(settings.value?.toolSearchHoldout));
const table = computed<ResultTable | undefined>(() => tableOf(savings.value?.toolSearch));

// Whole conversations too: the paragraphs a held-out conversation keeps are part of the prompt its cache holds.
const stableHoldoutPercent = computed<number>(() => asPercent(settings.value?.stableSystemPromptHoldout));
const stableTable = computed<ResultTable | undefined>(() => tableOf(savings.value?.stablePrompt));

// Drawn only on the turns that came back cold, both arms, so the table compares like with like.
const coldHoldoutPercent = computed<number>(() => asPercent(settings.value?.coldTrimHoldout));
const coldTable = computed<ResultTable | undefined>(() => tableOf(savings.value?.coldTrim));

// Whole conversations too: a tool's schema moving in or out of the prompt mid-conversation rewrites what the cache holds.
const hotSetHoldoutPercent = computed<number>(() => asPercent(settings.value?.toolHotSetHoldout));
const hotSetTable = computed<ResultTable | undefined>(() => tableOf(savings.value?.toolHotSet));

// Whole conversations too: a paragraph moving in or out of the instructions mid-conversation rewrites what the cache holds.
const onDemandGuidanceHoldoutPercent = computed<number>(() => asPercent(settings.value?.guidanceOnDemandHoldout));
const onDemandGuidanceTable = computed<ResultTable | undefined>(() => tableOf(savings.value?.guidanceOnDemand));
</script>

<template>
    <RowGroup data-setting="agent-tool-loading" :label="t(`sandbox.agentToolLoading.group`)">
        <template #info><TokenSavingsExplainer /></template>
        <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentToolLoading.group`)" /></template>
        <Row spine icon="wrench" :title="t(`sandbox.agentToolLoading.onDemand`)" :description="t(`sandbox.agentToolLoading.onDemandDescription`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.toolSearch ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ toolSearch: value })"
                />
            </template>
            <template v-if="settings?.toolSearch === true" #below>
                <ResultChip v-if="!advanced" :table="table" />
                <MeasurementPanel
                    v-else
                    :table="table"
                    :percent="holdoutPercent"
                    :note="t(`sandbox.agentToolLoading.ofConversationsLoadEverything`)"
                    :on-label="t(`sandbox.agentToolLoading.onDemandShort`)"
                    :off-label="t(`sandbox.agentToolLoading.allLoaded`)"
                    @commit="(toolSearchHoldout: number) => patch({ toolSearchHoldout })"
                />
            </template>
        </Row>

        <Row spine icon="lock" :title="t(`sandbox.agentToolLoading.stable`)" :description="t(`sandbox.agentToolLoading.stableDescription`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.stableSystemPrompt ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ stableSystemPrompt: value })"
                />
            </template>
            <template v-if="settings?.stableSystemPrompt === true" #below>
                <ResultChip v-if="!advanced" :table="stableTable" />
                <MeasurementPanel
                    v-else
                    :table="stableTable"
                    :percent="stableHoldoutPercent"
                    :note="t(`sandbox.agentToolLoading.ofConversationsKeepMoving`)"
                    :on-label="t(`sandbox.agentToolLoading.stableShort`)"
                    :off-label="t(`sandbox.agentToolLoading.stableMoving`)"
                    @commit="(stableSystemPromptHoldout: number) => patch({ stableSystemPromptHoldout })"
                />
            </template>
        </Row>

        <Row spine icon="compress" :title="t(`sandbox.agentToolLoading.coldTrim`)" :description="t(`sandbox.agentToolLoading.coldTrimDescription`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.coldTrim ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ coldTrim: value })"
                />
            </template>
            <template v-if="settings?.coldTrim === true" #below>
                <ResultChip v-if="!advanced" :table="coldTable" />
                <MeasurementPanel
                    v-else
                    :table="coldTable"
                    :percent="coldHoldoutPercent"
                    :note="t(`sandbox.agentToolLoading.ofConversationsResumeWhole`)"
                    :on-label="t(`sandbox.agentToolLoading.coldTrimShort`)"
                    :off-label="t(`sandbox.agentToolLoading.coldTrimWhole`)"
                    @commit="(coldTrimHoldout: number) => patch({ coldTrimHoldout })"
                />
            </template>
        </Row>
        <Row spine icon="bolt" :title="t(`sandbox.agentToolLoading.hotSet`)" :description="t(`sandbox.agentToolLoading.hotSetDescription`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.toolHotSet ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ toolHotSet: value })"
                />
            </template>
            <template v-if="settings?.toolHotSet === true" #below>
                <ResultChip v-if="!advanced" :table="hotSetTable" />
                <MeasurementPanel
                    v-else
                    :table="hotSetTable"
                    :percent="hotSetHoldoutPercent"
                    :note="t(`sandbox.agentToolLoading.ofConversationsLoadAllIntentic`)"
                    :on-label="t(`sandbox.agentToolLoading.hotSetShort`)"
                    :off-label="t(`sandbox.agentToolLoading.allLoaded`)"
                    @commit="(toolHotSetHoldout: number) => patch({ toolHotSetHoldout })"
                />
            </template>
        </Row>
        <Row spine icon="book" :title="t(`sandbox.agentToolLoading.guidanceOnDemand`)" :description="t(`sandbox.agentToolLoading.guidanceOnDemandDescription`)">
            <template #control>
                <ToggleSwitch
                    :model-value="settings?.guidanceOnDemand ?? true"
                    :disabled="settings === undefined"
                    @update:model-value="(value: boolean) => patch({ guidanceOnDemand: value })"
                />
            </template>
            <template v-if="settings?.guidanceOnDemand === true" #below>
                <ResultChip v-if="!advanced" :table="onDemandGuidanceTable" />
                <MeasurementPanel
                    v-else
                    :table="onDemandGuidanceTable"
                    :percent="onDemandGuidanceHoldoutPercent"
                    :note="t(`sandbox.agentToolLoading.ofConversationsTellInFull`)"
                    :on-label="t(`sandbox.agentToolLoading.guidanceOnDemandShort`)"
                    :off-label="t(`sandbox.agentToolLoading.guidanceInFull`)"
                    @commit="(guidanceOnDemandHoldout: number) => patch({ guidanceOnDemandHoldout })"
                />
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
