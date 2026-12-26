<!-- One use case's row before the guardrails are read: GuardrailRow's icon and title, which never change, drawn for
     real, and the picker that says its answer as a block of the picker's size. Drawn by the Guardrails page's outline
     (GuardrailsOutline.vue). -->
<script setup lang="ts">
import type { GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { Row } from "@intentic/ui";
import { USE_CASE_ICONS, useCaseTitle } from "../../models/sandbox/guardrails/guardrailWords";

defineProps<{ useCase: GuardrailUseCase }>();
</script>

<template>
    <Row :icon="USE_CASE_ICONS[useCase]" :title="useCaseTitle(useCase)" aria-hidden="true">
        <template #control><span class="skeleton block h-9 w-52 rounded-lg" /></template>
    </Row>
</template>
