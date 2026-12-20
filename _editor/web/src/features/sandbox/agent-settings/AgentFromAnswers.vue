<!-- THE AGENT PAGE'S SIMPLE SIDE (2026-12-19): what the agent does at the four moments a reader cares about, each read off
     the answer that decides it rather than set here. Finished work and a turn that breaks follow how the sandbox runs
     (the Overview's first answer); a question an agent would ask, by day and at night, follows the guardrails (its
     second). Each row says what is in force and links to its answer, so the one place a thing is changed stays the one
     place. Everything the page can tune (jobs, instructions, tools, every Finishing group) is its Advanced side. -->
<script setup lang="ts">
import { MODE_BREAKS } from "@intentic/sandbox-contract/schemas/turn-break";
import { Button, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { NAMED_RULES } from "../../../models/sandbox/environment/rules";
import { useRules } from "../../../models/sandbox/environment/useRules";
import { useNightQuestions } from "../../../models/sandbox/guardrails/nightQuestions";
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
    return byId(NAMED_RULES.land)?.enabled === true ? t(`sandbox.agentFromAnswers.finishedLands`) : t(`sandbox.agentFromAnswers.finishedOn`);
});

// The mode's answer, and how many endings the owner answered apart from it (Advanced ▸ Finishing).
const breaks = computed(() => {
    const apart = MODE_BREAKS.filter((ending) => settings.value?.turnBreaks?.[ending] !== undefined).length;
    const base = handsOff.value ? t(`sandbox.agentFromAnswers.breaksOff`) : t(`sandbox.agentFromAnswers.breaksOn`);
    return apart === 0 ? base : `${base} ${t(`sandbox.agentFromAnswers.breaksApart`, { count: apart }, apart)}`;
});

const questions = computed(() => {
    const rule = guardrails.decide(`agents.questions`)?.rule;
    if (rule === undefined) {
        return undefined;
    }
    return rule === `allow` ? t(`sandbox.agentFromAnswers.questionsGo`) : t(`sandbox.agentFromAnswers.questionsStop`);
});

const nightQuestions = useNightQuestions(() => settings.value?.nightHours.questions);
const night = computed(() => {
    const hours = settings.value?.nightHours;
    if (hours === undefined) {
        return undefined;
    }
    if (!hours.daily) {
        return t(`sandbox.agentFromAnswers.nightOff`);
    }
    const key = nightQuestions.answer.value === `defer` ? `sandbox.agentFromAnswers.nightDefer` : `sandbox.agentFromAnswers.nightDecide`;
    return t(key, { from: hours.from, to: hours.to });
});
</script>

<template>
    <RowGroup data-setting="agent-from-answers" :label="t(`sandbox.agentFromAnswers.group`)">
        <Row icon="check-circle" :title="t(`sandbox.agentFromAnswers.finished`)" :description="finished" data-from-answer="finished">
            <template #control>
                <Button :as="RouterLink" :to="toMode" size="small" tier="quiet">{{ t(`sandbox.mode.howItRuns`) }}</Button>
            </template>
        </Row>
        <Row icon="refresh" :title="t(`sandbox.agentRecovery.turnBreaks`)" :description="breaks" data-from-answer="breaks">
            <template #control>
                <Button :as="RouterLink" :to="toMode" size="small" tier="quiet">{{ t(`sandbox.mode.howItRuns`) }}</Button>
            </template>
        </Row>
        <Row icon="comments" :title="t(`sandbox.agentFromAnswers.questions`)" :description="questions" data-from-answer="questions">
            <template #control>
                <Button :as="RouterLink" :to="toGuardrails" size="small" tier="quiet">{{ t(`sandbox.sandboxNav.guardrails`) }}</Button>
            </template>
        </Row>
        <Row icon="moon" :title="t(`sandbox.agentNightHours.group`)" :description="night" data-from-answer="night">
            <template #control>
                <Button :as="RouterLink" :to="toGuardrails" size="small" tier="quiet">{{ t(`sandbox.sandboxNav.guardrails`) }}</Button>
            </template>
        </Row>
    </RowGroup>
</template>
