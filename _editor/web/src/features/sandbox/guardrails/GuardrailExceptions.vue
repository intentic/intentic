<!-- THE POSTURE'S EXCEPTIONS, under it (models/sandbox/guardrails/exceptions.ts): every answer this sandbox gives otherwise
     than Comfort or Secure would, one row each, saying what it answers and where the posture would answer otherwise, and
     taken back with one press, which returns it to following the posture. A conversation that answers whether it goes
     ahead without asking on its own (its menu's choice) is one row too, named by its title. A row from the workspace's settings says so,
     since an agent can write there; it only ever holds back more. Under them, the yeses given to single conversations,
     counted, with the way to Access ▸ Allowed, which lists and takes them back. With none, one line says every answer
     follows the posture. The whole picker for each use case is the page's Advanced side. -->
<script setup lang="ts">
import { Button, type IconName, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { setProceed } from "../../../models/fleet/useAgents-actions";
import { useTier } from "../../../client/sandbox/useTier";
import { here, page } from "../../../lib/routes/links";
import { exceptionKey, exceptionRemoval, type GuardrailException, useGuardrailExceptions } from "../../../models/sandbox/guardrails/exceptions";
import { postureWord, ruleWord, USE_CASE_ICONS, useCaseTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { useStandingGrants } from "../access/useStandingGrants";
import { actionLabel, serviceName } from "../data-protection/dataProtection";

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, refusal: guardrailsRefusal } = guardrails;
const { settings, patch, refusal: settingsRefusal } = useSandboxSettings();
const access = useAccess();
const { canShip } = useTier();
const exceptions = useGuardrailExceptions();
const { conversations, ownerWide } = useStandingGrants(canShip);
const allowedCount = computed(() => conversations.value.length + ownerWide.value.length);
const toAllowed = computed(() => here(page.sandboxSettings(`access`, { query: { section: `allowed` } })));

const posture = computed(() => (document.value === undefined ? undefined : postureWord(document.value.posture)));
const fromSettings = (exception: GuardrailException): boolean => exception.kind === `action` || exception.kind === `admission` || exception.kind === `nightQuestions`;
// The guardrails' own are the owner's and Full access's to take back; a conversation's, whoever may set it from its menu;
// a hold in the settings, whoever may write them.
const mayRemove = (exception: GuardrailException): boolean => {
    if (exception.kind === `conversation`) {
        return access.can(`agents.proceed`);
    }
    return fromSettings(exception) ? access.can(`settings.set`) : canSet.value;
};
const refusal = computed(() => guardrailsRefusal.value ?? settingsRefusal.value);

const iconOf = (exception: GuardrailException): IconName => {
    switch (exception.kind) {
        case `useCase`:
        case `item`:
            return USE_CASE_ICONS[exception.useCase];
        case `conversation`:
            return USE_CASE_ICONS[`agents.questions`];
        case `action`:
            return `send`;
        case `admission`:
            return `automations`;
        default:
            return `moon`;
    }
};

// `slack.*` is the whole service; `slack.message.send` one action of it.
const actionTitle = (key: string): string => {
    const [service = key, ...rest] = key.split(`.`);
    const action = rest.join(`.`);
    return action === `*` || action === `` ? serviceName(service) : `${serviceName(service)} · ${actionLabel(action)}`;
};

const titleOf = (exception: GuardrailException): string => {
    switch (exception.kind) {
        case `useCase`:
            return useCaseTitle(exception.useCase);
        case `item`:
            return `${useCaseTitle(exception.useCase)} · ${exception.useCase === `outward.actions` ? actionTitle(exception.item) : exception.item}`;
        case `conversation`:
            return exception.title;
        case `action`:
            return actionTitle(exception.key);
        case `admission`:
            return t(`sandbox.guardrails.admission.${exception.key}`);
        default:
            return t(`sandbox.guardrails.exceptions.night`);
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
            const given = guardrails.decide(exception.useCase)?.rule;
            if (given === undefined) {
                return ruleWord(exception.rule);
            }
            return given === exception.rule
                ? t(`sandbox.guardrails.exceptions.itemSame`, { rule: ruleWord(exception.rule) })
                : t(`sandbox.guardrails.exceptions.itemNote`, { rule: ruleWord(exception.rule), given: ruleWord(given) });
        }
        case `conversation`:
            return t(exception.proceed ? `sandbox.guardrails.exceptions.conversationGo` : `sandbox.guardrails.exceptions.conversationAsk`);
        case `action`:
        case `admission`:
            return t(`sandbox.guardrails.exceptions.settingsNote`, { rule: t(`sandbox.dataProtection.value.${exception.rule}`) });
        default:
            return t(`sandbox.guardrails.exceptions.nightNote`);
    }
};

const remove = (exception: GuardrailException): void => {
    const removal = exceptionRemoval(exception, settings.value);
    if (removal?.to === `guardrails`) {
        void guardrails.write(removal.write);
    } else if (removal?.to === `conversation`) {
        void setProceed(removal.id, null);
    } else if (removal !== undefined) {
        patch(removal.patch);
    }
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
