<!-- One use case's row before the guardrails are read: GuardrailRow's icon, title and note, which never change, drawn for
     real, and the picker that says its answer as a block of the picker's size. Drawn by the Guardrails page's outline
     (GuardrailsOutline.vue). -->
<script setup lang="ts">
import type { GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { Row } from "@intentic/ui";
import { USE_CASE_ICONS, useCaseNote, useCaseTitle } from "../../models/sandbox/guardrails/guardrailWords";

const { useCase, note = undefined } = defineProps<{
    useCase: GuardrailUseCase;
    /** Said under the title in place of the use case's own note, as GuardrailRow's `note` is. */
    note?: string;
}>();
</script>

<template>
    <Row :icon="USE_CASE_ICONS[useCase]" :title="useCaseTitle(useCase)" aria-hidden="true">
        <template #description>{{ note ?? useCaseNote(useCase) }}</template>
        <template #control><span class="skeleton block h-9 w-52 rounded-lg" /></template>
    </Row>
</template>
