<!-- An automation's settings as a column of label and value pairs, each value the place it is changed. -->
<script setup lang="ts">
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { computed } from "vue";
import type { AvailableSource } from "../catalog";
import { answersPhrase } from "../senderSummary";
import GateProperty from "./GateProperty.vue";
import GroupProperty from "./GroupProperty.vue";
import LastsProperty from "./LastsProperty.vue";
import ServiceProperty from "./ServiceProperty.vue";
import ReactsProperty from "./ReactsProperty.vue";
import RoleProperty from "./RoleProperty.vue";
import RungProperty from "./RungProperty.vue";
import PropertyRow from "./PropertyRow.vue";
import WorkProperty from "./WorkProperty.vue";
import { FIXED_VALUE } from "./propertyLook";
import ScheduleProperty from "./ScheduleProperty.vue";
import { t } from "../i18n.js";

const props = defineProps<{
    automation: AutomationSummary;
    triggerLabel: string;
    // Where a fire goes when it is not a new agent ("Continues …", "Your assistant", "Notifies you"); undefined for a new agent.
    targetPhrase: string | undefined;
    spent: boolean;
    listenerSources: readonly AvailableSource[];
}>();

// Who it answers, in words: set in the editor, since its rules are a list of people, not one value.
const answers = computed(() => answersPhrase(props.automation.senders));
</script>

<template>
    <!-- The page's grammar first, as every row on it reads (axes/axesWords.ts): when it acts, what runs, how long. -->
    <dl class="flex flex-col gap-2">
        <ScheduleProperty :automation="automation" :trigger-label="triggerLabel" :spent="spent" />
        <ReactsProperty :automation="automation" :listener-sources="listenerSources" />
        <PropertyRow :label="t(`axes.runs`)">
            <span :class="FIXED_VALUE" class="text-sm text-content">{{ targetPhrase ?? t(`axes.agent`) }}</span>
        </PropertyRow>
        <LastsProperty :automation="automation" />
        <!-- A conversation runs as itself on its own model, and a notification runs nothing: only a new agent has any of these. -->
        <template v-if="targetPhrase === undefined">
            <ServiceProperty :automation="automation" />
            <RoleProperty :automation="automation" />
            <RungProperty :automation="automation" />
        </template>
        <GateProperty :automation="automation" />
        <WorkProperty v-if="targetPhrase === undefined" :automation="automation" />
        <PropertyRow v-if="answers" :label="t(`automationRow.answers`)">
            <span :class="FIXED_VALUE" class="text-sm text-content">{{ answers }}</span>
        </PropertyRow>
        <GroupProperty :automation="automation" />
    </dl>
</template>
