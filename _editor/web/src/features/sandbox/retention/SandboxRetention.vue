<script setup lang="ts">
import {
    AgentRetentionDaysSchema,
    HeldCheckoutDaysSchema,
    RETENTION_DAYS_MAX,
    type RetentionSettings,
    RetentionSettingsSchema,
} from "@intentic/sandbox-contract/schemas/data-protection";
import { Await, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { numberSetting } from "../agent-settings/models/numberInputs";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";
import AuditKeeping from "./AuditKeeping.vue";
import DaysField from "./DaysField.vue";
import RetentionExplainer from "./RetentionExplainer.vue";
import RetentionOutline from "./RetentionOutline.vue";
import { KEEPING_ADVANCED, KEEPING_PAGE, type KeepingKey, type KeepingRow, RECORD_ROWS, WORKING_ROWS } from "./retentionRows";

// Keeping: how long this sandbox keeps everything it keeps, on one page, so "how long do we keep it" has one answer
// (2026-12-20). The copies of what people and agents wrote (settings.retention) were Agent ▸ Finishing, beside the
// archive row, and the audit trail's period was Audit log ▸ How it is kept, until 2026-10-16; how long a finished agent
// stays on the board and an idle one keeps its files were Agent ▸ Finishing's until 2026-12-20. The page was called
// Retention until then, and keeps that address. The numbers differ in one thing said on the rows: zero keeps a record
// forever, and a positive period deletes (archives, for an agent's card, and commits and frees, for its files), while the
// audit trail is always kept for a period, at least a month, since a trail that could be switched off records nothing.
//
// ONE SIMPLE | ADVANCED SWITCH FOR THE PAGE (parts/sandbox/pageDetail.ts). Simple is the three periods owners come for:
// conversations, restore points, finished agents. Advanced adds what is kept while agents work (WORKING_ROWS) and how the
// audit trail is kept, its period first.

const t = useT();
const { settings, loaded, patch, refusal } = useSandboxSettings();

const detail = usePageDetail(KEEPING_PAGE, () => t(`sandbox.sandboxNav.retention`), KEEPING_ADVANCED);
const { level, advanced } = detail;

const retention = computed((): RetentionSettings => settings.value?.retention ?? RetentionSettingsSchema.parse({}));

// Each key's bounds and default, read from its own schema, so the box cannot accept what the save would refuse.
const AGENTS = numberSetting(AgentRetentionDaysSchema);
const HELD = numberSetting(HeldCheckoutDaysSchema);
const COPY = { min: 0, max: RETENTION_DAYS_MAX };
const boundsOf = (key: KeepingKey) => {
    const own = key === `agentRetentionDays` ? AGENTS : key === `heldCheckoutDays` ? HELD : COPY;
    return { min: own.min ?? 0, max: own.max ?? RETENTION_DAYS_MAX };
};

// compat(daemon<1.470.0): it holds no period for the activity record, screenshots, recordings and camera pictures, so
// their answer is undefined and their rows are left out.
const daysOf = (key: KeepingKey): number | undefined => {
    if (key === `agentRetentionDays`) {
        return settings.value?.agentRetentionDays ?? AGENTS.default;
    }
    if (key === `heldCheckoutDays`) {
        return settings.value?.heldCheckoutDays ?? HELD.default;
    }
    return retention.value[key];
};

const save = (key: KeepingKey, days: number): void => {
    if (key === `agentRetentionDays` || key === `heldCheckoutDays`) {
        patch({ [key]: days });
        return;
    }
    patch({ retention: { ...retention.value, [key]: days } });
};

// Built in a computed, not a table at import: `t` reads the active language when it is called.
const words = (rows: readonly KeepingRow[]) =>
    rows.flatMap((row) => {
        const days = daysOf(row.key);
        return days === undefined ? [] : [{ ...row, days, title: t(row.title), description: t(row.note), ...boundsOf(row.key) }];
    });
const RECORDS = computed(() => words(RECORD_ROWS));
const WORKING = computed(() => words(WORKING_ROWS));
</script>

<template>
    <!-- The numbers are the sandbox's own or nothing: never the schema's defaults standing in for a read that has not
         answered, or that failed (the page showed "0 · forever" for every record under a failing read). -->
    <Await :of="loaded" :imprint="advanced ? `sandbox.retention.advanced` : `sandbox.retention`">
        <!-- The rows as they land with only the answers waiting, the same outline the wait for this page's code draws
             (RetentionOutline.vue). -->
        <template #fallback><RetentionOutline /></template>
        <div class="@container flex flex-col gap-6">
            <!-- The page's switch, where no hub draws it beside the title. -->
            <div v-if="!detail.hosted" class="flex justify-end">
                <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.retention`)" />
            </div>

            <RowGroup data-setting="retention-periods" :label="t(`sandbox.retention.title`)">
                <!-- How the numbers work, and the exceptions each row's one line leaves out: drawn behind the (i), so the rows
                     stay one line each. -->
                <template #info><RetentionExplainer /></template>
                <Row v-for="row in RECORDS" :key="row.key" :icon="row.icon" :title="row.title" :description="row.description">
                    <template #control>
                        <DaysField :days="row.days" :min="row.min" :max="row.max" :label="row.title" :disabled="settings === undefined" @commit="save(row.key, $event)" />
                    </template>
                </Row>
                <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
            </RowGroup>

            <template v-if="advanced">
                <RowGroup data-setting="retention-working" :label="t(`sandbox.retention.working`)">
                    <Row v-for="row in WORKING" :key="row.key" :icon="row.icon" :title="row.title" :description="row.description">
                        <template #control>
                            <DaysField :days="row.days" :min="row.min" :max="row.max" :label="row.title" :disabled="settings === undefined" @commit="save(row.key, $event)" />
                        </template>
                    </Row>
                </RowGroup>

                <AuditKeeping />
            </template>
        </div>
    </Await>
</template>
