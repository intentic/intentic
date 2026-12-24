<script setup lang="ts">
import { OWN_WAKE_SOURCES } from "@intentic/sandbox-contract/schemas/command-admission";
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { groupTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import GuardrailItemPicker from "../../../parts/sandbox/GuardrailItemPicker.vue";
import GuardrailRow from "../../../parts/sandbox/GuardrailRow.vue";
import AdmissionExplainer from "./AdmissionExplainer.vue";

// Whether work the owner's own setup starts may run at all (`work.starts`): one answer for all of it, then one per kind of
// trigger. It composes with each automation's own "ask every time", and the stricter wins. Work a stranger starts (a
// visitor, a bug report, a contact request) is `outside.strangers`, in the group before. Until 2026-12-24 these stood in
// settings.json, which an agent can write.

const t = useT();
const { knows } = useGuardrails();
</script>

<template>
    <RowGroup v-if="knows(`work.starts`)" data-setting="guardrails-admission" :label="groupTitle(`starts`)">
        <template #info>
            <AdmissionExplainer />
        </template>
        <GuardrailRow use-case="work.starts" :title="t(`sandbox.guardrails.admission.every`)" />
        <Row v-for="source in OWN_WAKE_SOURCES" :key="source" icon="automations" :title="t(`sandbox.guardrails.admission.${source}`)" indent>
            <template #control>
                <GuardrailItemPicker
                    use-case="work.starts"
                    :item="source"
                    :from="t(`sandbox.guardrails.admission.everyFrom`)"
                    :label="t(`sandbox.guardrails.admission.${source}`)"
                />
            </template>
        </Row>
    </RowGroup>
</template>
