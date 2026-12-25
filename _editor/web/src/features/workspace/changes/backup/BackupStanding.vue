<script setup lang="ts">
import { useTier } from "../../../../client/sandbox/useTier";
import { useBackupLines } from "../../../../models/changes/backup/useBackupLines";
import BackupStatusLine from "./BackupStatusLine.vue";

// WHAT STOPS THE SAVED VERSIONS FROM REACHING THE REMOTE, over History, for as long as it does. Backups that go by
// themselves are the glyph at the panel's foot (BackupGlyph.vue): until 2026-12-25 "Everything saved and backed up" stood
// here all day.

const { canShip } = useTier();
const { asking } = useBackupLines();
</script>

<template>
    <div v-if="asking.length > 0" class="flex shrink-0 flex-col gap-1 px-2 pt-2">
        <BackupStatusLine v-for="line in asking" :key="line.named ? line.repo : `all`" :line="line" :actionable="canShip" />
    </div>
</template>
