<!-- An environment need's own answer: this one tool's steps, approved alone, then the rebuild that brings it; or, for an
     app installed by name and removed again (`environment remove`), the approved steps that come back out; or a
     hand-written block the Nix profile now stands in for (`environment retire`), with what replaces it and what the agent
     chose to do without. -->
<script setup lang="ts">
import type { EnvironmentNeed } from "@intentic/sandbox-contract/schemas/environment";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { Code, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";
import { useNeedAnswer } from "./needAnswer";
import { useNeeds } from "../../models/needs/useNeeds";
import { here, page } from "../../lib/routes/links";

const t = useT();

const props = defineProps<{ need: Need; subject: EnvironmentNeed }>();

const needs = useNeeds();
// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, answer } = useNeedAnswer(() => props.need);
const approve = async (): Promise<void> => {
    const id = props.need.id;
    await answer({ failed: t(`needs.card.couldNotAnswer`), task: () => needs.answer.mutateAsync({ id, answer: { kind: `approve` } }) });
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <Code :code="subject.steps" lang="docker" :scroll-lines="12" />
        <template v-if="need.status === `open`">
            <template v-if="subject.replacedBy">
                <span class="text-2xs text-subtle">{{ t(`needs.environment.retireOne`, { tool: subject.tool, by: subject.replacedBy.join(`, `) }) }}</span>
                <span v-if="subject.without?.length" class="text-2xs text-warning">{{ t(`needs.environment.retireWithout`, { names: subject.without.join(`, `) }) }}</span>
            </template>
            <span v-else-if="subject.remove === true" class="text-2xs text-subtle">{{ t(`needs.environment.removeOne`, { tool: subject.tool }) }}</span>
            <span v-else class="text-2xs text-subtle">{{ t(`needs.environment.approveOne`, { tool: subject.tool }) }}</span>
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="approve">{{ t(`needs.environment.approve`) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </template>
        <!-- Approved, not yet built: the rebuild is where the sandbox is run, so the Environment card is where it is started. -->
        <div v-else class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-content/85">{{ t(`needs.environment.rebuildToFinish`, { tool: subject.tool }) }}</span>
            <ChatDecisionButton tone="primary" icon="refresh" :to="here(page.sandboxSettings(`environment`))">{{ t(`needs.environment.openRebuild`) }}</ChatDecisionButton>
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
