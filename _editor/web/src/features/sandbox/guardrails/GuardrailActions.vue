<script setup lang="ts">
import { RowGroup, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { groupTitle, ruleWord } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import GuardrailItemPicker from "../../../parts/sandbox/GuardrailItemPicker.vue";
import { actionLabel, serviceName } from "../data-protection/dataProtection";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";
import { apartActions, outwardItems, type ServiceRow, serviceItem, serviceRows, settingsHolds } from "./outwardActions";
import { useOutwardActions } from "./useOutwardActions";

// Out in the world: what the agent does as the owner (a message, a post, an office act an extension declares), one row
// per service under the use case's own row, each with an answer of its own or the use case's; then whether work a
// stranger starts may run, and what happens to the risky three in a turn that read outside content. A service's answer is
// the guardrails item `outward.actions:<service>.*`. Its actions set apart one by one (the agent's CLI can set one) are
// said under it, and so is a stricter rule left in the workspace's settings, which still holds since it may only tighten.

const t = useT();
const { document } = useGuardrails();
const { settings } = useSandboxSettings();
const offered = useOutwardActions();

const legacy = computed(() => settings.value?.actionRules ?? {});
const items = computed(() => outwardItems(document.value?.items ?? {}));
const rows = computed(() => serviceRows(offered.value, [...Object.keys(items.value), ...Object.keys(legacy.value)]));

const actionOf = (key: string): string => actionLabel(key.split(`.`).slice(1).join(`.`));
const covers = (row: ServiceRow): string => (row.keys.length === 0 ? t(`sandbox.guardrails.actions.everyAction`) : row.keys.map(actionOf).join(` · `));
const apartLine = (row: ServiceRow): string | undefined => {
    const apart = apartActions(items.value, row);
    return apart.length === 0
        ? undefined
        : t(`sandbox.guardrails.actions.apart`, { actions: apart.map(({ key, rule }) => `${actionOf(key)}: ${ruleWord(rule)}`).join(` · `) });
};
// In the words Data protection uses for the same rules.
const holdsLine = (row: ServiceRow): string | undefined => {
    const holds = settingsHolds(legacy.value, row);
    return holds.length === 0
        ? undefined
        : t(`sandbox.guardrails.actions.settingsHold`, {
              actions: holds.map(({ key, rule }) => `${key.endsWith(`.*`) ? covers(row) : actionOf(key)}: ${t(`sandbox.dataProtection.value.${rule}`)}`).join(` · `),
          });
};
</script>

<template>
    <RowGroup data-setting="guardrails-world" :label="groupTitle(`world`)">
        <GuardrailRow use-case="outward.actions" />
        <Row v-for="row in rows" :key="row.service" icon="send" :title="serviceName(row.service)" :description="covers(row)" indent>
            <template #control>
                <GuardrailItemPicker
                    use-case="outward.actions"
                    :item="serviceItem(row)"
                    :from="t(`sandbox.guardrails.actions.allServices`)"
                    :label="serviceName(row.service)"
                />
            </template>
            <template v-if="apartLine(row) !== undefined || holdsLine(row) !== undefined" #below>
                <p v-if="apartLine(row) !== undefined" class="text-2xs text-muted">{{ apartLine(row) }}</p>
                <p v-if="holdsLine(row) !== undefined" class="text-2xs text-muted">{{ holdsLine(row) }}</p>
            </template>
        </Row>
        <GuardrailRow use-case="outside.strangers" />
        <GuardrailRow use-case="outside.risky" />
    </RowGroup>
</template>
