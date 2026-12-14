<script setup lang="ts">
import { isScratch, type GitChange, type ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import { useT } from "@intentic/ui/i18n";

// The quiet words after a Changes row's name: scratch every save leaves out (an environment file, left out for the
// passwords and keys it holds, says so rather than "scratch"), or a git repository of its own that this one records
// only as a pointer to a commit (GitHub issue #69), whose edits are committed inside it.

const t = useT();
defineProps<{ change: GitChange; scratch: readonly ScratchPath[] }>();

const isSecrets = (path: string, scratch: readonly ScratchPath[]): boolean => scratch.some((entry) => entry.reason === `secrets` && entry.path === path);
</script>

<template>
    <span v-if="isSecrets(change.path, scratch)" class="shrink-0 text-2xs text-subtle">{{ t(`workspace.reviewPanel.secretsTag`) }}</span>
    <span v-else-if="isScratch(change.path, scratch)" class="shrink-0 text-2xs text-subtle">{{ t(`workspace.reviewPanel.scratchTag`) }}</span>
    <span v-if="change.repository === `embedded`" class="shrink-0 text-2xs text-subtle">{{ t(`workspace.reviewPanel.repositoryTag`) }}</span>
    <span v-else-if="change.repository === `submodule`" class="shrink-0 text-2xs text-subtle">{{ t(`workspace.reviewPanel.submoduleTag`) }}</span>
</template>
