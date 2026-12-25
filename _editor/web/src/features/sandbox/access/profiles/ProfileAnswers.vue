<script setup lang="ts">
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { AgentAccess } from "@intentic/sandbox-contract/schemas/members";
import { RoleFace, Section, SegmentedControl, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import EditPicker from "../EditPicker.vue";
import ReachPicker from "../ReachPicker.vue";
import AiAccountsPicker from "../ai-accounts/AiAccountsPicker.vue";
import FoldersField from "../folders/FoldersField.vue";
import AssistantRoleField from "../person/AssistantRoleField.vue";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import { useRoleReach } from "../useRoleReach";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import { useExtensions } from "../../../../models/extensions/useExtensions";
import AccessSpends from "./AccessSpends.vue";
import ExtensionReach from "./ExtensionReach.vue";
import ToolSwitches from "./ToolSwitches.vue";
import { withShelves } from "../../../../models/sandbox/access/toolShelves";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";

// ONE ACCESS'S ANSWERS (schemas/access-profiles.ts), for whoever holds it: people, bots and roles alike. Simple asks
// the two things most owners decide, what its people do and which folders it reaches, and says under them what it may
// spend, each a press that opens Advanced on it. Advanced, the Access page's switch (SandboxAccess.vue), asks every limit.
// A role holds an access for its limits only, and draws those as what it reaches, on its own Access tab
// (features/sandbox/roles/access/RoleReachFacets.vue), out of the same pickers.

const { profile, disabled = false } = defineProps<{ profile: AccessProfile; disabled?: boolean }>();
const emit = defineEmits<{ change: [profile: AccessProfile] }>();
const t = useT();
const advanced = usePageAdvanced();
const { reach } = useRoleReach();
const { extensions } = useExtensions();
const set = (change: Partial<AccessProfile>): void => emit(`change`, { ...profile, ...change });
const agents = computed(() =>
    ([`off`, `chat`, `run`, `home`] as const).map((value) => ({ value, label: t(`sandbox.accessProfiles.agents_${value}`) })),
);
const chat = computed(() => profile.agents === `chat`);
// The list of assistants names the roles a chat may talk to, and the one role an assistant wears, so it goes with the choice.
const pickAgents = (value: AgentAccess): void =>
    set({
        agents: value,
        ...(value === profile.agents ? {} : { assistants: undefined }),
        ...(value === `chat` || value === `home` ? { edit: undefined } : {}),
        ...(value === `chat` ? { areas: profile.areas ?? [] } : {}),
    });
const pickAreas = (areas: string[] | undefined): void => {
    const edit = profile.edit;
    set({
        areas,
        edit: areas === undefined || edit === undefined ? edit : edit === `all` ? areas : edit.filter((id) => areas.includes(id)),
        ...(chat.value ? { assistants: profile.assistants?.filter((id) => reach(areas).some((role) => role.id === id)) } : {}),
    });
};
// Which of the roles a chat's folders hand over it may talk to: every one, or the ones ticked.
const talkSections = computed(() => [
    { key: `assistants`, entries: reach(profile.areas).map((role) => ({ value: role.id, label: role.label ?? role.id })) },
]);
// The roles held to it: a conversation wearing one reaches no more than this access, whoever it works for. A card is
// listed here rather than pointing here itself, since the card sits in the workspace where a conversation could edit it.
const { roles } = useRoles();
const roleSections = computed(() => [
    { key: `roles`, entries: roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id })) },
]);
const modes = computed(() => [
    { value: `all`, label: t(`sandbox.accessProfiles.allAssistants`) },
    { value: `some`, label: t(`sandbox.sandboxAccess.reachSome`) },
]);

const drives = computed(() => profile.agents !== `off`);
</script>
<template>
    <fieldset :disabled="disabled" class="flex min-w-0 flex-col gap-5 border-0 p-0" :class="{ 'pointer-events-none': disabled }">
        <Section :label="t(`sandbox.sandboxAccess.agentsSection`)"
            ><SegmentedControl wrap :model-value="profile.agents ?? `run`" :options="agents" @update:model-value="pickAgents"
        /></Section>
        <label v-if="advanced && profile.agents === `home`" class="flex items-center gap-3 text-sm"
            ><ToggleSwitch :model-value="profile.lands === true" @update:model-value="set({ lands: $event })" />{{
                t(`sandbox.sandboxAccess.homeLands`)
            }}</label
        >
        <AssistantRoleField
            v-if="profile.agents === `home`"
            :assistants="profile.assistants"
            :disabled="disabled"
            @change="set({ assistants: $event })"
        />
        <Section :label="t(`sandbox.sandboxAccess.seeSection`)"
            ><FoldersField :picked="profile.areas" :chat="chat" :disabled="disabled" @change="pickAreas"
        /></Section>

        <!-- Simple: what it may spend, a press opening every limit. -->
        <AccessSpends
            v-if="!advanced && drives"
            :credentials="profile.credentials"
            :ai-accounts="profile.aiAccounts"
            :tools="profile.tools"
        />

        <template v-if="advanced">
            <Section v-if="profile.agents !== `chat` && profile.agents !== `home`" :label="t(`sandbox.sandboxAccess.editSection`)"
                ><EditPicker
                    :edit="profile.edit ?? `none`"
                    :see="profile.areas"
                    :disabled="disabled"
                    @change="set({ edit: $event === `none` ? undefined : $event })"
            /></Section>
            <Section :label="t(`sandbox.sandboxAccess.reachSection`)"
                ><ReachPicker
                    :reach="profile.credentials ?? `all`"
                    :disabled="disabled"
                    @change="set({ credentials: $event === `all` ? undefined : $event })"
            /></Section>
            <Section :label="t(`sandbox.sandboxAccess.aiAccountsSection`)"
                ><AiAccountsPicker
                    :accounts="profile.aiAccounts ?? `all`"
                    :disabled="disabled"
                    @change="set({ aiAccounts: $event === `all` ? undefined : [...$event] })"
            /></Section>
            <Section :label="t(`sandbox.accessProfiles.tools`)"
                ><ToolSwitches :tools="profile.tools" :disabled="disabled" @change="set({ tools: $event })"
            /></Section>
            <Section :label="t(`sandbox.accessProfiles.extensions`)"
                ><ExtensionReach
                    :extensions="profile.tools?.extensions"
                    :installed="extensions"
                    :disabled="disabled"
                    @change="set({ tools: withShelves(profile.tools, { extensions: $event }) })"
            /></Section>
            <Section :label="t(`sandbox.accessProfiles.roles`)">
                <MultiPick
                    :sections="roleSections"
                    :picked="profile.roles ?? []"
                    :disabled="disabled"
                    :aria-label="t(`sandbox.accessProfiles.roles`)"
                    :search-label="t(`sandbox.accessProfiles.roles`)"
                    @change="set({ roles: $event.length === 0 ? undefined : $event })"
                    ><template #mark="{ value, size }"
                        ><RoleFace :role="roles.find((role) => role.id === value) ?? { id: value }" :size="size" /></template
                ></MultiPick>
            </Section>
            <Section v-if="chat" :label="t(`sandbox.accessProfiles.assistants`)">
                <SegmentedControl
                    wrap
                    :model-value="profile.assistants === undefined ? `all` : `some`"
                    :options="modes"
                    @update:model-value="set({ assistants: $event === `all` ? undefined : [] })"
                />
                <MultiPick
                    v-if="profile.assistants !== undefined"
                    :sections="talkSections"
                    :picked="profile.assistants"
                    :disabled="disabled"
                    :aria-label="t(`sandbox.accessProfiles.assistants`)"
                    :search-label="t(`sandbox.accessProfiles.assistants`)"
                    @change="set({ assistants: $event })"
                    ><template #mark="{ value, size }"
                        ><RoleFace :role="reach(profile.areas).find((role) => role.id === value) ?? { id: value }" :size="size" /></template
                ></MultiPick>
            </Section>
        </template>
    </fieldset>
</template>
