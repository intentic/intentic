<!-- Keeping before it is read: every row drawn for real, since titles and notes are the same whatever the sandbox holds,
     and only the answers wait: a box and its unit's room, a switch, two fields. The level the page was last left at
     decides which groups stand, as it decides on the page. Drawn by the page's own wait and by the wait for its code
     (SandboxHub.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useDetailLevel } from "../../../parts/sandbox/detailLevel";
import { AUDIT_ROW, KEEPING_ADVANCED, KEEPING_PAGE, RECORD_ROWS, UNIT, WORKING_ROWS } from "./retentionRows";

const t = useT();
// The page's own level when drawn inside it, and the one it keeps in this browser when drawn before its code has come.
const level = useDetailLevel(`page:${KEEPING_PAGE}`, KEEPING_ADVANCED);
// How the audit trail is kept (AuditKeeping.vue): its period, then a switch, an address and a key, each a field as wide
// as the real one.
const KEEPING = [
    { icon: AUDIT_ROW.icon, title: AUDIT_ROW.title, note: AUDIT_ROW.note, control: `` },
    { icon: `eye`, title: `sandbox.sandboxAudit.readsTitle`, note: `sandbox.sandboxAudit.readsDescription`, control: `h-6 w-11 rounded-full` },
    { icon: `external-link`, title: `sandbox.sandboxAudit.forwardTitle`, note: `sandbox.sandboxAudit.forwardDescription`, control: `h-7 w-72 max-w-full rounded-md` },
    { icon: `key`, title: `sandbox.sandboxAudit.forwardSecretLabel`, note: `sandbox.sandboxAudit.forwardSecretHint`, control: `h-7 w-72 max-w-full rounded-md` },
] as const;
const GROUPS = [
    { label: `sandbox.retention.title`, rows: RECORD_ROWS, advanced: false },
    { label: `sandbox.retention.working`, rows: WORKING_ROWS, advanced: true },
] as const;
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <template v-for="group in GROUPS" :key="group.label">
            <RowGroup v-if="!group.advanced || level === `advanced`" :label="t(group.label)">
                <Row v-for="row in group.rows" :key="row.key" :icon="row.icon" :title="t(row.title)" :description="t(row.note)">
                    <template #control>
                        <span class="flex items-center gap-2" aria-hidden="true"><span class="skeleton block h-7 w-20" /><span :class="UNIT" /></span>
                    </template>
                </Row>
            </RowGroup>
        </template>
        <RowGroup v-if="level === `advanced`" :label="t(`sandbox.retention.auditKeeping`)">
            <Row v-for="row in KEEPING" :key="row.title" :icon="row.icon" :title="t(row.title)" :description="t(row.note)">
                <template #control>
                    <span v-if="row.control === ``" class="flex items-center gap-2" aria-hidden="true"><span class="skeleton block h-7 w-20" /><span :class="UNIT" /></span>
                    <span v-else class="skeleton block" :class="row.control" aria-hidden="true" />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
