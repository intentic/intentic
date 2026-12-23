<!-- Guardrails before they are read: the posture's row and the places that answer otherwise, which is all Simple draws, and
     under them on Advanced the first two groups with every use case's row, their titles and notes drawn for real since they
     never change, and each answer as a block. Drawn by the page's own wait and by the wait for its code (SandboxHub.vue),
     so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { GUARDRAIL_GROUPS, groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { storedDetail } from "../../../parts/sandbox/detailLevel";
import GuardrailRowOutline from "../../../parts/sandbox/GuardrailRowOutline.vue";

const t = useT();
// The page's own switch, read where it is kept: the wait for the page's code stands outside the page that provides it.
const { level } = storedDetail(`page:guardrails`);
// The groups the first screen shows, as the page draws them (SandboxGuardrails.vue): in the sandbox, on your computers.
const GROUPS = GUARDRAIL_GROUPS.filter((group) => group.key === `sandbox` || group.key === `computers`);
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <!-- The posture's row (GuardrailPosture.vue): its fixed title, the posture's note as a bar, the two-way choice as a block. -->
        <RowGroup :label="t(`sandbox.guardrails.posture.group`)">
            <Row icon="pause" :title="t(`sandbox.guardrails.posture.title`)" aria-hidden="true">
                <template #description><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-64 max-w-full" /></span></template>
                <template #control><span class="skeleton block h-7 w-32 rounded-lg" /></template>
            </Row>
        </RowGroup>
        <RowGroup :label="t(`sandbox.guardrails.exceptions.group`)"><SkeletonRows :rows="2" description meta /></RowGroup>
        <template v-if="level === `advanced`">
            <RowGroup v-for="group in GROUPS" :key="group.key" :label="groupTitle(group.key)">
                <GuardrailRowOutline v-for="useCase in group.useCases" :key="useCase" :use-case="useCase" />
            </RowGroup>
        </template>
    </div>
</template>
