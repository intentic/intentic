<script setup lang="ts">
import { Button, RowGroup, RowNote, ui } from "@intentic/ui";
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { useSandboxBackup } from "./useSandboxBackup";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../../lib/routes/links";
import { selfBackupWarning, selfWarningWords } from "../../../../models/sandbox/devices/backups/deviceBackups";
import { backupsRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { useMachineRows } from "../../placement/useMoveTo";
import { BACKUP_MACHINES } from "./backupMachines";

// THIS SANDBOX'S COPIES ELSEWHERE, two ways. On a computer of the owner's whose daily backups they turned on
// (deviceBackups.ts), a warning once its backup there is days old, leading to that computer's Backups section, where the
// fix is; backups being optional, no backup at all and a round that is off say nothing. On a cloud machine read from the app on a computer that could hold a
// second copy, desktop sync offered: not a warning, nothing is broken, and not dismissible, because turning sync on is
// what makes it go away, and it is one tab from here.

const t = useT();
const { unbacked } = useSandboxBackup();

const { rows, ownSlug, readAt } = inject(BACKUP_MACHINES, useMachineRows, true);
const warning = computed(() => selfBackupWarning(rows.value, ownSlug.value, readAt.value));
const warningWords = computed(() => (warning.value === undefined ? `` : selfWarningWords(warning.value, readAt.value)));
</script>

<template>
    <div v-if="warning || unbacked" class="flex flex-col gap-6">
        <RowGroup v-if="warning" :label="t(`sandbox.sandboxBackupCard.backups`)">
            <RowNote icon="exclamation-triangle" tone="warning">
                <span class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span>{{ warningWords }}</span>
                    <RouterLink :to="backupsRoute(warning.machine.key)" :class="ui.textButton({ flush: true })">{{ t(`sandbox.sandboxBackupCard.openBackups`, { name: warning.machine.label }) }}</RouterLink>
                </span>
            </RowNote>
        </RowGroup>
        <RowGroup v-if="unbacked" :label="t(`sandbox.sandboxBackupCard.heading`)">
            <RowNote variant="block">
                <div class="flex flex-col gap-3">
                    <p class="text-xs text-muted">{{ t(`sandbox.sandboxBackupCard.detail`) }}</p>
                    <div class="flex flex-wrap items-center gap-2">
                        <RouterLink :to="here(page.devices())">
                            <Button tier="accent" :label="t(`sandbox.sandboxBackupCard.turnOnSync`)" size="small">
                                <template #icon><Icon name="desktop" /></template>
                            </Button>
                        </RouterLink>
                        <span class="text-2xs text-subtle">{{ t(`sandbox.sandboxBackupCard.whatSyncDoes`) }}</span>
                    </div>
                </div>
            </RowNote>
        </RowGroup>
    </div>
</template>
