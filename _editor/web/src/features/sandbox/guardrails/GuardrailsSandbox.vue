<!-- In the sandbox: a command the safety judge would flag, a package install, and restarting the sandbox. Asking about a
     command is the judge itself: it runs, reading the policy below, only while that use case asks, so the judge's model
     is said under that row, with the way to change it on Models. Which commands reach the judge at all is reference,
     behind the (i). Until 2026-12-02 the judge had its own Off / Watch / On switch and installs their own Automatic / Ask
     / Never, both in settings.json; the guardrail posture answers both now, and Watch, a judge that never held anything,
     went with it. -->
<script setup lang="ts">
import { Button, InfoDialog, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { modelChoiceLabel } from "../../../models/providers/modelPins";
import { useRoleModel } from "../../../models/providers/roleModel";
import { groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import AgentSafetyRules from "./AgentSafetyRules.vue";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";

const t = useT();
const guardrails = useGuardrails();
const judge = useRoleModel(`safety-judge`);

const judging = computed(() => guardrails.decide(`sandbox.commands`)?.rule === `ask`);
// Resolved chain for role `safety-judge`; empty means no model is set, and flagged commands fall back to the standing rule.
const judgeChain = computed<readonly string[]>(() => judge.chain.value.map(modelChoiceLabel));

const installs = computed(() => guardrails.decide(`sandbox.installs`)?.rule);
const installsNote = computed(() => {
    if (installs.value === `ask`) {
        return t(`sandbox.guardrails.installs.askNote`);
    }
    return installs.value === `never` ? t(`sandbox.guardrails.installs.neverNote`) : undefined;
});
</script>

<template>
    <RowGroup data-setting="guardrails-sandbox" :label="groupTitle(`sandbox`)">
        <template #info>
            <InfoDialog :title="t(`sandbox.agentSafetyRules.whatGetsStopped`)" size="lg"><AgentSafetyRules /></InfoDialog>
        </template>
        <GuardrailRow use-case="sandbox.commands">
            <template v-if="judging" #below>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1" data-guardrails-judge>
                    <p v-if="judgeChain.length > 0" class="text-2xs text-muted">
                        <span class="text-content">{{ t(`sandbox.agentSafetyJudge.judgedBy`) }}</span
                        >: {{ judgeChain.join(t(`sandbox.agentSafetyJudge.then`)) }}.
                    </p>
                    <!-- Asking with no model set: nothing reads the policy, and flagged commands fall back to the standing rule. -->
                    <p v-else class="text-2xs text-warning">
                        <span class="font-medium">{{ t(`sandbox.agentSafetyJudge.noModelSetJudge`) }}</span
                        >{{ t(`sandbox.agentSafetyJudge.nothingReadsPolicyEvery`) }}
                    </p>
                    <!-- Names the job, so Models opens on the judge's own row rather than on a Simple view that has none. -->
                    <Button
                        :as="RouterLink"
                        :to="here(page.sandboxSettings(`agent`, { query: { job: `safety-judge` } }))"
                        size="small"
                        tier="quiet"
                    >
                        {{ t(`sandbox.agentSafetyJudge.changeInModels`) }}
                    </Button>
                </div>
            </template>
        </GuardrailRow>
        <GuardrailRow use-case="sandbox.installs">
            <template v-if="installsNote !== undefined" #below>
                <p class="text-2xs text-muted">{{ installsNote }}</p>
            </template>
        </GuardrailRow>
        <GuardrailRow use-case="sandbox.restart" />
    </RowGroup>
</template>
