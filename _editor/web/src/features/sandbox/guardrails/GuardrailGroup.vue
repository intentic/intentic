<!-- One of the Guardrails page's groups: the question a reader brings as its title and a row for each use case that
     answers it. Its search mark is written where the page places it, as a plain attribute the hub's search index can
     read. -->
<script setup lang="ts">
import { RowGroup } from "@intentic/ui";
import { GUARDRAIL_GROUPS, type GuardrailGroupKey, groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";

const { group } = defineProps<{ group: GuardrailGroupKey }>();

const useCases = GUARDRAIL_GROUPS.find((entry) => entry.key === group)?.useCases ?? [];
</script>

<template>
    <RowGroup :label="groupTitle(group)">
        <GuardrailRow v-for="useCase in useCases" :key="useCase" :use-case="useCase" />
    </RowGroup>
</template>
