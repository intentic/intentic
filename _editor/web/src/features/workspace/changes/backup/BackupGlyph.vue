<!-- That the saved versions are backed up, or on their way there, in one glyph; nothing while something stops them, which
     BackupStanding.vue says in words. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useBackupLines } from "../../../../models/changes/backup/useBackupLines";

const t = useT();
const { settled } = useBackupLines();
const done = computed(() => settled.value?.state === `backed-up`);
const words = computed(() => (done.value ? t(`workspace.backup.backedUp`) : t(`workspace.backup.maker.sending`)));
</script>

<template>
    <span v-if="settled" class="flex shrink-0" :data-backup-state="settled.state" v-tooltip.top="words">
        <Icon :name="done ? `cloud-check` : `cloud-upload`" class="text-xs" :class="done ? `text-success` : `text-muted`" :aria-label="words" />
    </span>
</template>
