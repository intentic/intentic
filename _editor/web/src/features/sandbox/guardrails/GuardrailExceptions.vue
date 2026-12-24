<!-- THE POSTURE'S EXCEPTIONS, under it (models/sandbox/guardrails/exceptions.ts): every answer this sandbox gives otherwise
     than Comfort or Secure would, one row each, saying what it answers and where the posture would answer otherwise, and
     taken back with one press, which returns it to following the posture. A conversation that answers whether it goes
     ahead without asking on its own (its menu's choice) is one row too, named by its title. Under them, the yeses given to
     single conversations, counted, with the way to Access ▸ Allowed, which lists and takes them back. With none, one line
     says every answer follows the posture. The whole picker for each use case is the page's Advanced side. -->
<script setup lang="ts">
import { isOwnWakeSource } from "@intentic/sandbox-contract/schemas/command-admission";
import type { GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { Button, type IconName, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { setProceed } from "../../../models/fleet/useAgents-actions";
import { useTier } from "../../../client/sandbox/useTier";
import { here, page } from "../../../lib/routes/links";
import { clearing, exceptionKey, type GuardrailException, useGuardrailExceptions } from "../../../models/sandbox/guardrails/exceptions";
import { postureWord, ruleWord, USE_CASE_ICONS, useCaseTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import { useStandingGrants } from "../access/useStandingGrants";
import { actionLabel, serviceName } from "../data-protection/dataProtection";

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, refusal } = guardrails;
const access = useAccess();
const { canShip } = useTier();
const exceptions = useGuardrailExceptions();
const { conversations, ownerWide, stacks } = useStandingGrants(canShip);
const allowedCount = computed(() => conversations.value.length + ownerWide.value.length + stacks.value.length);
const toAllowed = computed(() => here(page.sandboxSettings(`access`, { query: { section: `allowed` } })));

const posture = computed(() => (document.value === undefined ? undefined : postureWord(document.value.posture)));
// The guardrails' own are the owner's and Full access's to take back; a conversation's, whoever may set it from its menu.
const mayRemove = (exception: GuardrailException): boolean => (exception.kind === `conversation` ? access.can(`agents.proceed`) : canSet.value);

const iconOf = (exception: GuardrailException): IconName => USE_CASE_ICONS[exception.kind === `conversation` ? `agents.questions` : exception.useCase];

// `slack.*` is the whole service; `slack.message.send` one action of it.
const actionTitle = (key: string): string => {
    const [service = key, ...rest] = key.split(`.`);
    const action = rest.join(`.`);
    return action === `*` || action === `` ? serviceName(service) : `${serviceName(service)} · ${actionLabel(action)}`;
};

const itemTitle = (useCase: GuardrailUseCase, item: string): string => {
    if (useCase === `outward.actions`) {
        return actionTitle(item);
    }
    return useCase === `work.starts` && isOwnWakeSource(item) ? t(`sandbox.guardrails.admission.${item}`) : item;
};

const titleOf = (exception: GuardrailException): string => {
    switch (exception.kind) {
        case `useCase`:
            return useCaseTitle(exception.useCase);
        case `item`:
            return `${useCaseTitle(exception.useCase)} · ${itemTitle(exception.useCase, exception.item)}`;
        case `conversation`:
            return exception.title;
    }
};

const noteOf = (exception: GuardrailException): string => {
    switch (exception.kind) {
        case `useCase`: {
            const given = guardrails.postureRule(exception.useCase);
            if (given === undefined || posture.value === undefined) {
                return ruleWord(exception.rule);
            }
            // The same answer the posture gives now is still set apart: it stays when the posture moves.
            return given === exception.rule
                ? t(`sandbox.guardrails.exceptions.useCaseSame`, { rule: ruleWord(exception.rule) })
                : t(`sandbox.guardrails.exceptions.useCaseNote`, { rule: ruleWord(exception.rule), posture: posture.value, given: ruleWord(given) });
        }
        case `item`: {
            const given = guardrails.follows(exception.useCase, exception.item);
            if (given === undefined) {
                return ruleWord(exception.rule);
            }
            return given === exception.rule
                ? t(`sandbox.guardrails.exceptions.itemSame`, { rule: ruleWord(exception.rule) })
                : t(`sandbox.guardrails.exceptions.itemNote`, { rule: ruleWord(exception.rule), given: ruleWord(given) });
        }
        case `conversation`:
            return t(exception.proceed ? `sandbox.guardrails.exceptions.conversationGo` : `sandbox.guardrails.exceptions.conversationAsk`);
    }
};

const remove = (exception: GuardrailException): void => {
    void (exception.kind === `conversation` ? setProceed(exception.id, null) : guardrails.write(clearing(exception)));
};
</script>

<template>
    <RowGroup v-if="guardrails.served.value" data-setting="guardrails-exceptions" :label="t(`sandbox.guardrails.exceptions.group`)">
        <Row
            v-for="exception in exceptions"
            :key="exceptionKey(exception)"
            :icon="iconOf(exception)"
            :title="titleOf(exception)"
            :description="noteOf(exception)"
            :data-guardrail-exception="exception.kind"
        >
            <template #control>
                <Button v-if="mayRemove(exception)" size="small" tier="quiet" :label="t(`ui.action.remove`)" @click="remove(exception)" />
            </template>
        </Row>
        <RowNote v-if="exceptions.length === 0 && posture !== undefined" data-guardrail-exceptions-none>
            {{ t(`sandbox.guardrails.exceptions.none`, { posture }) }}
        </RowNote>
        <Row v-if="canShip" icon="check-circle" :title="t(`sandbox.guardrails.exceptions.allowed`)" data-guardrail-exceptions-allowed>
            <template #description>{{ t(`sandbox.guardrails.exceptions.allowedNote`, { count: allowedCount }, allowedCount) }}</template>
            <template #control>
                <Button :as="RouterLink" :to="toAllowed" size="small" tier="quiet">{{ t(`sandbox.guardrails.exceptions.allowedLink`) }}</Button>
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
