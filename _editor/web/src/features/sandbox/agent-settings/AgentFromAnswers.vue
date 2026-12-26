<!-- THE AGENT PAGE'S SIMPLE SIDE (2026-12-19): what the agent does at the four moments a reader cares about, each read off
     the answer that decides it rather than set here. Finished work and a turn that breaks follow how the sandbox runs
     (the Overview's first answer); a question an agent would ask, whether or not they are there, follows the guardrails (its
     second). Each row says what is in force and links to its answer, so the one place a thing is changed stays the one
     place. Everything the page can tune (jobs, instructions, tools, every Finishing group) is its Advanced side. -->
<script setup lang="ts">
import { MANAGED_RULE_IDS } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { MODE_BREAKS } from "@intentic/sandbox-contract/schemas/turn-break";
import { Button, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { useRules } from "../../../models/sandbox/environment/useRules";
import { useWhenAway } from "../../../models/sandbox/guardrails/awayQuestions";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { settingHash } from "../../../workbench/hub/hubSearch";

const t = useT();
const { settings } = useSandboxSettings();
const { byId } = useRules();
const guardrails = useGuardrails();

const handsOff = computed(() => settings.value?.mode === `hands-off`);
const toMode = computed(() => here(page.sandboxSettings(`overview`, { hash: settingHash(`overview-mode`) })));
const toGuardrails = computed(() => here(page.sandboxSettings(`guardrails`)));

// Hands-off keeps landing, saving and backing up on by itself; hands-on goes by the owner's own land rule.
const finished = computed(() => {
    if (handsOff.value) {
        return t(`sandbox.agentFromAnswers.finishedOff`);
    }
    return byId(MANAGED_RULE_IDS.land)?.enabled === true ? t(`sandbox.agentFromAnswers.finishedLands`) : t(`sandbox.agentFromAnswers.finishedOn`);
});

// The mode's answer, and how many endings the owner answered apart from it (Advanced ▸ Finishing).
const breaks = computed(() => {
    const apart = MODE_BREAKS.filter((ending) => settings.value?.turnBreaks?.[ending] !== undefined).length;
    const base = handsOff.value ? t(`sandbox.agentFromAnswers.breaksOff`) : t(`sandbox.agentFromAnswers.breaksOn`);
    return apart === 0 ? base : `${base} · ${t(`sandbox.agentFromAnswers.breaksApart`, { count: apart }, apart)}`;
});

const questions = computed(() => {
    const rule = guardrails.decide(`agents.questions`)?.rule;
    if (rule === undefined) {
        return undefined;
    }
    return rule === `allow` ? t(`sandbox.agentFromAnswers.questionsGo`) : t(`sandbox.agentFromAnswers.questionsStop`);
});

const { away, questions: awayQuestions } = useWhenAway();
const whenAway = computed(() => {
    if (away.value === undefined) {
        return undefined;
    }
    if (!away.value.carryOn) {
        return t(`sandbox.agentFromAnswers.awayWaits`);
    }
    const key = awayQuestions.value === `defer` ? `sandbox.agentFromAnswers.awayDefer` : `sandbox.agentFromAnswers.awayDecide`;
    return t(key, { minutes: away.value.afterMinutes });
});
</script>

<template>
    <RowGroup data-setting="agent-from-answers" :label="t(`sandbox.agentFromAnswers.group`)">
        <Row icon="check-circle" :title="t(`sandbox.agentFromAnswers.finished`)" data-from-answer="finished">
            <template #control>
                <span class="text-xs text-muted">{{ finished }}</span>
                <Button :as="RouterLink" :to="toMode" size="small" tier="quiet">{{ t(`sandbox.mode.howItRuns`) }}</Button>
            </template>
        </Row>
        <Row icon="refresh" :title="t(`sandbox.agentRecovery.turnBreaks`)" data-from-answer="breaks">
            <template #control>
                <span class="text-xs text-muted">{{ breaks }}</span>
                <Button :as="RouterLink" :to="toMode" size="small" tier="quiet">{{ t(`sandbox.mode.howItRuns`) }}</Button>
            </template>
        </Row>
        <Row icon="comments" :title="t(`sandbox.agentFromAnswers.questions`)" data-from-answer="questions">
            <template #control>
                <span class="text-xs text-muted">{{ questions }}</span>
                <Button :as="RouterLink" :to="toGuardrails" size="small" tier="quiet">{{ t(`sandbox.sandboxNav.guardrails`) }}</Button>
            </template>
        </Row>
        <Row v-if="whenAway !== undefined" icon="moon" :title="t(`sandbox.agentWhenAway.group`)" data-from-answer="away">
            <template #control>
                <span class="text-xs text-muted">{{ whenAway }}</span>
                <Button :as="RouterLink" :to="toGuardrails" size="small" tier="quiet">{{ t(`sandbox.sandboxNav.guardrails`) }}</Button>
            </template>
        </Row>
    </RowGroup>
</template>
