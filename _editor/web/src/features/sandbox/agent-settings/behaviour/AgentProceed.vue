<script setup lang="ts">
import { Button, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";

// Whether agents carry on with their own recommendation instead of stopping for a go-ahead: the guardrails' `agents.questions`
// (the daemon's agent/run/decide/proceed.ts). Any one conversation can say otherwise from its card's menu, and its
// subagents follow it; while the owner is away, what is chosen for that decides (AgentWhenAway.vue). It was this group's own switch, settings.json's
// `proceedWithoutAsking`, until 2026-12-02: read-only here now, as the answer it is, with the way to change it.

const t = useT();
const guardrails = useGuardrails();

const proceeds = computed(() => {
    const rule = guardrails.decide(`agents.questions`)?.rule;
    return rule === undefined ? undefined : rule === `allow`;
});
const description = computed(() => {
    if (proceeds.value === undefined) {
        return undefined;
    }
    return proceeds.value ? t(`sandbox.agentProceed.goesAhead`) : t(`sandbox.agentProceed.stops`);
});
</script>

<template>
    <RowGroup data-setting="agent-proceed" :label="t(`sandbox.agentProceed.group`)">
        <Row icon="play" :title="t(`sandbox.agentProceed.title`)" :description="description">
            <template #control>
                <Button :as="RouterLink" :to="here(page.sandboxSettings(`guardrails`))" size="small" tier="quiet">
                    {{ t(`sandbox.agentProceed.changeInGuardrails`) }}
                </Button>
            </template>
        </Row>
    </RowGroup>
</template>
