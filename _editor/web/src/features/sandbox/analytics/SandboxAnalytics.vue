<script setup lang="ts">
import { Notice, Row, RowNote, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";

// What this box sends Intentic, each on a switch of its own: product analytics, above each person's own setting
// (analyticsGate.ts reads it), and (2027-01-01) what goes wrong in it (sandbox problem-reports/). Rows, not a group:
// Sandbox ▸ Privacy shield sets them under the shield. They are the sandbox's settings, which Full access writes, so
// someone given only the Privacy shield reads them here with who changes them. Until their access is known, the switches
// stand and the daemon decides.

const t = useT();
const { settings, patch, refusal } = useSandboxSettings();
const access = useAccess();
const mayChange = computed(() => !access.known.value || access.can(`settings.set`));
const rows = computed(() => [
    { key: `productAnalytics` as const, icon: `eye` as const, title: t(`sandbox.analytics.title`) },
    { key: `problemReports` as const, icon: `exclamation-triangle` as const, title: t(`sandbox.analytics.problems`) },
]);
</script>

<template>
    <Row v-for="row in rows" :key="row.key" :icon="row.icon" :title="row.title">
        <template #control>
            <ToggleSwitch
                v-if="mayChange"
                :model-value="settings?.[row.key] ?? true"
                :disabled="settings === undefined"
                :aria-label="row.title"
                @update:model-value="(value: boolean) => patch({ [row.key]: value })"
            />
            <span v-else-if="settings !== undefined" class="text-xs text-muted">{{ settings[row.key] ?? true ? t(`sandbox.analytics.on`) : t(`sandbox.analytics.off`) }}</span>
        </template>
    </Row>
    <RowNote v-if="!mayChange">{{ t(`sandbox.analytics.whoChanges`) }}</RowNote>
    <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
</template>
