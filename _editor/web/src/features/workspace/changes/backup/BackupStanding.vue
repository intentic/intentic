<script setup lang="ts">
import { computed } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { SHARED_SCOPE } from "../../../../app/workspaceScope";
import { useTier } from "../../../../client/sandbox/useTier";
import { backupLines } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import { useChanges } from "../../../../models/changes/useChanges";
import BackupStatusLine from "./BackupStatusLine.vue";

// WHERE THE SAVED VERSIONS STAND AGAINST THE REMOTE, at the head of the restore points: the one place a hands-off sandbox
// says it when nothing is wrong, since its Changes panel is offered only when something is (models/changes/needsLook.ts).

const { audience } = useAudience();
const { canShip } = useTier();
const backup = useBackup();
const changes = useChanges(SHARED_SCOPE);

const lines = computed(() => backupLines(backup.status.value, audience.value, { clean: changes.loaded.value && changes.count.value === 0 }));
</script>

<template>
    <div v-if="lines.length > 0" class="flex shrink-0 flex-col gap-1 px-2 pt-2">
        <BackupStatusLine v-for="line in lines" :key="line.named ? line.repo : `all`" :line="line" :actionable="canShip" />
    </div>
</template>
