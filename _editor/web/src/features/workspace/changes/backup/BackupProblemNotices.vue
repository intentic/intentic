<script setup lang="ts">
import { computed } from "vue";
import { problemRepos } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import BackupProblemNotice from "./BackupProblemNotice.vue";

// What automatic pushes met, one banner a repository (BackupProblemNotice), for a sandbox that backs up by itself. A
// repository a push pressed here already reports (`pressed`, the panel's failures by repository) is said there alone.

const { pressed } = defineProps<{ pressed: ReadonlyMap<string, unknown> }>();

const backup = useBackup();
const problems = computed(() =>
    backup.status.value?.automatic === true ? problemRepos(backup.status.value).filter((repo) => !pressed.has(repo.repo)) : [],
);
</script>

<template>
    <div v-if="problems.length > 0" class="flex shrink-0 flex-col gap-2">
        <BackupProblemNotice v-for="repo in problems" :key="repo.repo" :repo="repo" />
    </div>
</template>
