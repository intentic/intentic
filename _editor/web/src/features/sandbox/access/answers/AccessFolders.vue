<script setup lang="ts">
import { accessFence, accessFolder, accessFolders, fenceAllows, fenceReaches, isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useMembers } from "../../../../client/sandbox/useMembers";
import { useOrgPolicy } from "../../../../client/sandbox/access/useOrgPolicy";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import FolderPicker from "../../../../parts/sandbox/FolderPicker.vue";

// THE FOLDERS AN ACCESS NAMES, picked off the workspace's own tree: every folder of it, or only those inside `within`,
// where an answer may not reach past another (editing past what is seen). Drawn as paths, kept as the access keeps them
// (sandbox-contract `accessFolder`). An organisation holding the folders hands out only those somebody here already has
// (the daemon's access/refuse-access.ts), so only those are offered.

const {
    picked,
    label,
    within = undefined,
    disabled = false,
} = defineProps<{ picked: readonly string[]; label: string; within?: readonly string[] | undefined; disabled?: boolean }>();
const emit = defineEmits<{ change: [folders: string[]] }>();
const t = useT();

const { modeOf } = useOrgPolicy();
const { profiles } = useAccessProfiles();
const { members } = useMembers();
const given = computed(() =>
    [...members.value, ...profiles.value].flatMap(({ areas, edit }) => [...(areas ?? []), ...(Array.isArray(edit) ? edit : [])]),
);
const bounds = computed(() => [within, modeOf(`areas`) === `open` ? undefined : given.value].map(accessFence));
// A folder on the way down to one that may be picked stays, since it is how the picker gets there; it cannot be picked.
const excludes = (path: string): boolean => isSandboxPath(path) || bounds.value.some((fence) => !fenceReaches(fence, path));
const passing = (path: string): boolean => bounds.value.some((fence) => !fenceAllows(fence, path));

// What is no folder (an older sandbox's area, an entry typed by hand) keeps its chip, so it can be seen and dropped.
const shown = computed(() => picked.map((entry) => (accessFence([entry]) ?? [])[0] ?? entry));
const change = (next: string[]): void => {
    const kept = new Map(shown.value.map((path, at) => [path, picked[at] ?? path]));
    emit(`change`, accessFolders(next.map((path) => kept.get(path) ?? accessFolder(path))));
};
</script>

<template>
    <FolderPicker
        :model-value="shown"
        multiple
        :excludes="excludes"
        :passing="passing"
        :disabled="disabled"
        :label="label"
        :placeholder="t(`sandbox.sandboxAccess.noFolderPicked`)"
        @update:model-value="change"
    />
</template>
