<script setup lang="ts">
import { SegmentedControl, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { roleHome } from "@intentic/sandbox-contract/policy/role-home";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import AccessFolders from "./AccessFolders.vue";

// WHERE AN ACCESS REACHES: the whole workspace, or the folders picked. Its holders see those folders and their agents work
// inside them (the daemon's sandbox for a fenced turn holds them and nothing else). For a person who only chats, the
// folders are the whole of the access, so there is no whole workspace to pick: they talk to the roles that start in
// them, drawn on the row under this one as the folders are picked.

const t = useT();

const { picked, chat = false, disabled = false } = defineProps<{ picked: readonly string[] | undefined; chat?: boolean; disabled?: boolean }>();
// `undefined` is the whole workspace; a list, even empty, is the access deciding.
const emit = defineEmits<{ change: [folders: string[] | undefined] }>();

const { roles } = useRoles();

type Scope = `whole` | `some`;
const scope = computed<Scope>(() => (picked === undefined && !chat ? `whole` : `some`));
// What each scope means rides on it as a hover card, rather than as a line under the control.
const SCOPES = computed(() => [
    {
        value: `whole` as const,
        label: t(`sandbox.sandboxAccess.wholeWorkspace`),
        icon: `globe` as const,
        title: { title: t(`sandbox.sandboxAccess.tipSeeWholeTitle`), note: t(`sandbox.sandboxAccess.tipSeeNote`) },
    },
    {
        value: `some` as const,
        label: t(`sandbox.sandboxAccess.onlySomeFolders`),
        icon: `folder` as const,
        title: { title: t(`sandbox.sandboxAccess.tipPickedFolders`), note: t(`sandbox.sandboxAccess.tipSeeNote`) },
    },
]);
// Narrowing starts from nothing picked rather than everything: a fence that silently held every folder would read as
// narrowed while reaching everything.
const pickScope = (next: Scope): void => emit(`change`, next === `whole` ? undefined : [...(picked ?? [])]);

// Every role at the workspace root is a dead end for a chat, said once instead of found folder by folder.
const nobodyAnywhere = computed(() => chat && roles.value.every((role) => roleHome(role) === undefined));
</script>

<template>
    <div class="flex flex-col gap-2.5">
        <SegmentedControl
            wrap
            v-if="!chat"
            :model-value="scope"
            :options="SCOPES"
            :class="{ 'pointer-events-none opacity-60': disabled }"
            @update:model-value="pickScope"
        />
        <template v-if="scope === `some`">
            <AccessFolders
                :picked="picked ?? []"
                :disabled="disabled"
                :label="t(`sandbox.sandboxAccess.seeSection`)"
                @change="(folders) => emit(`change`, folders)"
            />
            <p v-if="nobodyAnywhere" class="text-xs text-muted">
                {{ t(`sandbox.sandboxAccess.noRoleAnywhere`) }}
                <RouterLink :to="here(page.sandboxSettings(`roles`))" :class="ui.textButton({ tone: `content`, dotted: true, inline: true })">{{ t(`sandbox.sandboxAccess.giveAssistantFolder`) }}</RouterLink>
            </p>
        </template>
    </div>
</template>
