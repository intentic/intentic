<script setup lang="ts">
import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { useTier } from "../../../../client/sandbox/useTier";
import { backupAction, problemDetails, problemSentence } from "../../../../models/changes/backup/backupWords";
import { useBackupPress } from "../../../../models/changes/backup/useBackup";
import BackupAction from "./BackupAction.vue";
import SecretFindings from "./SecretFindings.vue";

// A PROBLEM AN AUTOMATIC PUSH MET, on the Changes panel, in GitFailureNotice's shape: which repository, the
// sentence, git's own reason, and the one press (BackupAction). Not dismissable: it stands while the daemon says it.

const t = useT();
const { audience } = useAudience();

const { repo } = defineProps<{ repo: RepoBackup }>();

const { canShip } = useTier();
const action = computed(() => backupAction(repo));
const sentence = computed(() => (repo.problem === undefined ? `` : problemSentence(repo, repo.problem, audience.value)));
const details = computed(() => (repo.problem === undefined ? `` : problemDetails(repo.problem)));
const findings = computed(() => (action.value?.kind === `secret` ? action.value.findings : []));
// Under the text rather than in the actions slot, which never shrinks: a secret's two presses, and the fixing line,
// whose conversation title truncates only where the banner bounds its width.
const below = computed(() => action.value?.kind === `secret` || action.value?.kind === `fixing`);
// A secret's reason restates the sentence and the findings listed under it.
const reason = computed(() => (repo.problem?.kind === `secret` ? undefined : repo.problem?.reason));
// What the daemon answered a press it did not take.
const { refusal } = useBackupPress(() => repo.repo);
</script>

<template>
    <Notice :tone="repo.problem?.kind === `secret` ? `warning` : `danger`" size="sm" :data-backup-problem="repo.problem?.kind">
        <span class="block font-medium">{{ t(`workspace.backup.bannerTitle`, { repo: repo.repo }) }}</span>
        <span class="block break-words">{{ sentence }}</span>
        <span v-if="reason" class="line-clamp-3 break-words text-muted" v-tooltip.top.overflow="details">{{ reason }}</span>
        <SecretFindings v-if="findings.length > 0" :findings="findings" class="mt-1" />
        <span v-if="refusal" class="block break-words text-danger">{{ refusal }}</span>
        <!-- A secret's two presses wrap under what was found; the actions slot holds one press beside the text. -->
        <BackupAction v-if="canShip && action && below" :action="action" :repo="repo.repo" tier="boring" class="mt-1.5" />
        <template v-if="canShip && action && !below" #actions><BackupAction :action="action" :repo="repo.repo" tier="boring" /></template>
    </Notice>
</template>
