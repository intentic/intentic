<script setup lang="ts">
import { isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { roleHome } from "@intentic/sandbox-contract/policy/role-home";
import { Notice, type NoticeModel, RoleFace, SegmentedControl } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import { useOrgPolicy } from "../../../organisations/useOrgPolicy";
import FolderPicker from "../../../../parts/sandbox/FolderPicker.vue";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import type { PickSection } from "../../../../components/pick/multiPick";
import { useRoleReach } from "../useRoleReach";
import { areaName, useFolderAreas } from "./useFolderAreas";

// WHERE AN ACCESS REACHES: the whole workspace, or the folders picked. Its holders see those folders and their agents work
// inside them (the daemon's sandbox for a fenced turn holds them and nothing else). For a person who only chats, the
// folders are the whole of the access, so there is no whole workspace to pick: they talk to the roles that start in
// them, drawn under the folders as they are picked. Stored as areas (useFolderAreas.ts), which nobody names any more.
// An organisation holding the Areas section keeps the areas it handed out: then only those are offered, by their folders.

const t = useT();

const { picked, chat = false, disabled = false } = defineProps<{ picked: readonly string[] | undefined; chat?: boolean; disabled?: boolean }>();
// `undefined` is the whole workspace; a list, even empty, is the access deciding.
const emit = defineEmits<{ change: [areas: string[] | undefined] }>();

const { areas, foldersOf, areasFor } = useFolderAreas();
const { reach } = useRoleReach();
const { roles } = useRoles();
const { modeOf } = useOrgPolicy();
const orgHeld = computed(() => modeOf(`areas`) !== `open`);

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

// The folders picked, as chips; a pick is turned into the areas admitting it before it is handed on.
const busy = ref(false);
const failure = ref<NoticeModel>();
const folders = computed(() => foldersOf(picked));
const pickFolders = async (next: string[]): Promise<void> => {
    failure.value = undefined;
    busy.value = true;
    try {
        // allow(view-lifetime): the area made here admits one folder and is reused by the next pick of it, so a pick lost to a closing panel leaves nothing half done; the emit only fills the open panel's unsaved draft, which closes with it. The picker is held while it runs, so a press cannot repeat it.
        emit(`change`, await areasFor(next, picked));
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.sandboxAccess.foldersFailed`));
    } finally {
        busy.value = false;
    }
};

// Only the organisation's areas: each by the folders it admits, ticked as a whole.
const heldSections = computed<PickSection[]>(() => [
    { key: `areas`, entries: areas.value.map((area) => ({ value: area.id, label: areaName(area), detail: area.folders.join(`, `) })) },
]);

// Who a chat reaches here: the roles starting inside these folders. Every role at the workspace root is a dead end for
// a chat, said once instead of found folder by folder.
const talksTo = computed(() => (chat ? reach(picked ?? []) : []));
const nobodyAnywhere = computed(() => chat && roles.value.every((role) => roleHome(role) === undefined));
</script>

<template>
    <div class="flex flex-col gap-2.5">
        <SegmentedControl
            v-if="!chat"
            :model-value="scope"
            :options="SCOPES"
            :class="{ 'pointer-events-none opacity-60': disabled }"
            @update:model-value="pickScope"
        />
        <template v-if="scope === `some`">
            <MultiPick
                v-if="orgHeld"
                :sections="heldSections"
                :picked="picked ?? []"
                :search-label="t(`sandbox.sandboxAccess.folderSearch`)"
                :aria-label="t(`sandbox.sandboxAccess.seeSection`)"
                :disabled="disabled"
                @change="(next) => emit(`change`, next)"
            />
            <FolderPicker
                v-else
                :model-value="folders"
                multiple
                :excludes="isSandboxPath"
                :disabled="disabled || busy"
                :label="t(`sandbox.sandboxAccess.seeSection`)"
                :placeholder="t(`sandbox.sandboxAccess.noFolderPicked`)"
                @update:model-value="pickFolders"
            />
            <Notice v-if="failure" :of="failure" />

            <!-- A chat's folders hand it the roles starting there: their faces, as the folders are picked. -->
            <p v-if="nobodyAnywhere" class="text-xs text-muted">
                {{ t(`sandbox.sandboxAccess.noRoleAnywhere`) }}
                <RouterLink :to="here(page.sandboxSettings(`roles`))" class="text-content underline">{{ t(`sandbox.sandboxAccess.giveAssistantFolder`) }}</RouterLink>
            </p>
            <div v-else-if="chat && talksTo.length > 0" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-talks-to>
                <span class="text-muted">{{ t(`sandbox.sandboxAccess.talksTo`) }}</span>
                <span v-for="role in talksTo" :key="role.id" class="flex items-center gap-1 text-content"
                    ><RoleFace :role="role" :size="16" /><span>{{ role.label ?? role.id }}</span></span
                >
            </div>
            <p v-else-if="chat && (picked ?? []).length > 0" class="ui-field-error">{{ t(`sandbox.sandboxAccess.noRoleWorksHere`) }}</p>
        </template>
    </div>
</template>
