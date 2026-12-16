<!-- Retention before it is read: every row of the table and of how the audit trail is kept drawn for real, since they are
     the same whatever the sandbox holds, and only the answers wait: a box and its unit's room, a switch, two fields.
     Drawn by the page's own wait and by the wait for its code (SandboxHub.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { AUDIT_ROW, RETENTION_ROWS, UNIT } from "./retentionRows";

const t = useT();
const ROWS = [...RETENTION_ROWS, AUDIT_ROW];
// How the audit trail is kept (AuditKeeping.vue): a switch, then an address and a key, each a field as wide as the real one.
const KEEPING = [
    { icon: `eye`, title: `sandbox.sandboxAudit.readsTitle`, note: `sandbox.sandboxAudit.readsDescription`, control: `h-6 w-11 rounded-full` },
    { icon: `external-link`, title: `sandbox.sandboxAudit.forwardTitle`, note: `sandbox.sandboxAudit.forwardDescription`, control: `h-7 w-72 max-w-full rounded-md` },
    { icon: `key`, title: `sandbox.sandboxAudit.forwardSecretLabel`, note: `sandbox.sandboxAudit.forwardSecretHint`, control: `h-7 w-72 max-w-full rounded-md` },
] as const;
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <RowGroup :label="t(`sandbox.retention.title`)">
            <Row v-for="row in ROWS" :key="row.title" :icon="row.icon" :title="t(row.title)" :description="t(row.note)">
                <template #control>
                    <span class="flex items-center gap-2" aria-hidden="true"><span class="skeleton block h-7 w-20" /><span :class="UNIT" /></span>
                </template>
            </Row>
        </RowGroup>
        <RowGroup :label="t(`sandbox.retention.auditKeeping`)">
            <Row v-for="row in KEEPING" :key="row.title" :icon="row.icon" :title="t(row.title)" :description="t(row.note)">
                <template #control><span class="skeleton block" :class="row.control" aria-hidden="true" /></template>
            </Row>
        </RowGroup>
    </div>
</template>
