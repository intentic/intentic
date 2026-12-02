<script setup lang="ts">
import type { AdmissionPolicy, AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import { InfoHint, Notice, Picker, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { ADMISSION_KEYS, type AdmissionKey, admissionOptions } from "./outwardActions";

// Whether work the owner's own setup starts may run at all, per kind of trigger (`settings.admission`): run, wait in
// Approvals, or be refused. It composes with each automation's own "ask every time", and the stricter wins. Settable only
// through the public-office preset until 2026-10-16. Work a stranger starts (a visitor, a bug report, a contact request)
// left this group for the guardrails' `outside.strangers` on 2026-12-02, and its keys left settings.json.

const t = useT();
const { settings, patch, refusal } = useSandboxSettings();

const admission = computed<AdmissionPolicy | undefined>(() => settings.value?.admission);
const setRule = (key: AdmissionKey, rule: AdmissionRule): void => {
    if (admission.value !== undefined) {
        // SAFETY: admissionOptions offers a workflow no `hold`, the one value its field refuses.
        patch({ admission: { ...admission.value, [key]: rule } as AdmissionPolicy });
    }
};
</script>

<template>
    <RowGroup data-setting="guardrails-admission" :label="t(`sandbox.guardrails.admission.title`)">
        <template #info>
            <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.guardrails.admission.title`) })">
                <span class="block text-xs text-content">{{ t(`sandbox.guardrails.admission.intro`) }}</span>
            </InfoHint>
        </template>
        <Row v-for="key in ADMISSION_KEYS" :key="key" icon="automations" :title="t(`sandbox.guardrails.admission.${key}`)">
            <template #control>
                <Picker
                    :model-value="admission?.[key]"
                    :options="admissionOptions(key)"
                    :disabled="admission === undefined"
                    class="w-52 justify-between text-xs"
                    :aria-label="t(`sandbox.guardrails.admission.${key}`)"
                    :header="t(`sandbox.guardrails.admission.${key}`)"
                    @update:model-value="(next: AdmissionRule | undefined) => next !== undefined && setRule(key, next)"
                />
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
