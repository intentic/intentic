<script setup lang="ts">
import { RowGroup, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { groupTitle, ruleWord } from "../../../models/sandbox/guardrails/guardrailWords";
import HintLanes from "../../../components/hint/HintLanes.vue";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import GuardrailItemPicker from "../../../parts/sandbox/GuardrailItemPicker.vue";
import { actionLabel, serviceName } from "../data-protection/dataProtection";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";
import { apartActions, outwardItems, type ServiceRow, serviceItem, serviceRows } from "./outwardActions";
import { useOutwardActions } from "./useOutwardActions";

// Out in the world: what the agent does as the owner (a message, a post, an office act an extension declares), one row
// per service under the use case's own row, each with an answer of its own or the use case's; then whether work a
// stranger starts may run, and what happens to the risky three in a turn that read outside content. A service's answer is
// the guardrails item `outward.actions:<service>.*`. Its actions set apart one by one (the public-office preset sets each)
// are said under it.

const t = useT();
const { document } = useGuardrails();
const offered = useOutwardActions();

const items = computed(() => outwardItems(document.value?.items ?? {}));
const rows = computed(() => serviceRows(offered.value, Object.keys(items.value)));

const actionOf = (key: string): string => actionLabel(key.split(`.`).slice(1).join(`.`));
const apartLine = (row: ServiceRow): string | undefined => {
    const apart = apartActions(items.value, row);
    return apart.length === 0
        ? undefined
        : t(`sandbox.guardrails.actions.apart`, { actions: apart.map(({ key, rule }) => `${actionOf(key)}: ${ruleWord(rule)}`).join(` · `) });
};
</script>

<template>
    <RowGroup data-setting="guardrails-world" :label="groupTitle(`world`)">
        <GuardrailRow use-case="outward.actions" />
        <Row v-for="row in rows" :key="row.service" icon="send" :title="serviceName(row.service)" indent>
            <!-- A service nothing here has named an action of covers every one, which its name says. -->
            <template v-if="row.keys.length > 0" #hint>
                <HintLanes
                    :title="t(`sandbox.guardrails.countsAs`)"
                    :lanes="[{ apart: true, steps: row.keys.map((key) => ({ text: actionOf(key) })) }]"
                />
            </template>
            <template #control>
                <GuardrailItemPicker
                    use-case="outward.actions"
                    :item="serviceItem(row)"
                    :from="t(`sandbox.guardrails.actions.allServices`)"
                    :label="serviceName(row.service)"
                />
            </template>
            <template v-if="apartLine(row) !== undefined" #below>
                <p class="text-2xs text-muted">{{ apartLine(row) }}</p>
            </template>
        </Row>
        <GuardrailRow use-case="outside.strangers" />
        <GuardrailRow use-case="outside.risky" />
    </RowGroup>
</template>
