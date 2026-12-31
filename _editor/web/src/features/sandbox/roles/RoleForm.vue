<script setup lang="ts">
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnBriefingNoteId } from "@intentic/sandbox-contract/schemas/roles";
import type { VoicePicks } from "@intentic/sandbox-contract/schemas/voice";
import { Notice, type NoticeModel, useRemembered } from "@intentic/ui";
import { ref } from "vue";
import type { BrowserAccount } from "../../extensions/useBrowserAccounts";
import RoleAccessFields from "./RoleAccessFields.vue";
import RoleFormTabs, { type RoleFormSection } from "./RoleFormTabs.vue";
import RoleIdentityFields from "./RoleIdentityFields.vue";
import RoleRunsFields from "./RoleRunsFields.vue";
import RoleToldFields from "./RoleToldFields.vue";

// Role editor: one of four questions shown at a time via its tabs (RoleFormTabs.vue), one component each. It draws no
// surface: each tab is row groups on the page, as every other settings page is. The draft is the parent's, mutated in
// place. What a role may reach is not on the card: the Access tab edits the access that holds it (RoleAccessFields),
// which is kept off the workspace.

export interface RoleDraft {
    /** The saved role's id; always set, since a role is created before it's edited. */
    original: string;
    label: string;
    capabilities: string[];
    // Workspace-relative; at most one, matching what <FolderPicker> models.
    startIn: string[];
    // Which system prompt a session on this role runs; undefined (the default) follows the sandbox. The TEXT lives in
    // the kit folder (useRoleKit), not here, so the autosave can't rewrite it every keystroke.
    systemPromptMode: SystemPromptMode | undefined;
    // The one-line sentence a new chat is matched on (Role.brief); "" is a role with none, stored as absent.
    brief: string;
    // Which nested repositories its conversations carry (Role.context.repos). undefined means every repository (the
    // default); a list, even empty, is the role deciding, empty means the workspace repository alone.
    carries: string[] | undefined;
    // A list of models the card still holds in place of a setup (RoleRunsOn.vue); empty, the ordinary state, is stored as
    // absent. Carried so that a save of anything else leaves it as it is.
    models: ModelPin[];
    // Which of the notes the sandbox prepends to each message this role does without (Role.briefing.omit). Empty is
    // stored as absent: a role that dropped nothing says nothing.
    omitNotes: TurnBriefingNoteId[];
    // Which harness profile its conversations run on whatever model serves them (Role.harnessProfile); undefined (Auto)
    // leaves it to the model's own card and the sandbox, and is stored as absent.
    harnessProfile: HarnessProfile | undefined;
    // What it is called by aloud (Role.wakeWord), as it was typed; "" is a role with no name to call, stored as absent.
    wakeWord: string;
    // Which voice speaks its replies in a language (Role.voices); empty, stored as absent, is the sandbox's own.
    voices: VoicePicks;
}

const { draft, accounts, connected, error, showRepositories } = defineProps<{
    draft: RoleDraft;
    showRepositories?: boolean;
    /** Logged-in browser profiles, one per account, so a twice-connected site appears twice. */
    accounts: readonly BrowserAccount[];
    /** Which of those are signed in far enough to act. */
    connected: readonly string[];
    error?: NoticeModel;
}>();

// Storage links open the repository controls; other visits keep the last tab across roles, so switching roles compares
// the same part of each one.
const section = showRepositories
    ? ref<RoleFormSection>(`runs`)
    : useRemembered<RoleFormSection>(`roles.section`, `identity`, `place`, [`identity`, `access`, `runs`, `told`]);
</script>

<template>
    <div class="flex flex-col gap-6">
        <RoleFormTabs v-model="section" />

        <!-- A save that failed is about the role, whichever tab is open, so it is said above them all. -->
        <Notice v-if="error !== undefined" :of="error" />

        <RoleIdentityFields v-if="section === `identity`" :draft="draft" :accounts="accounts" :connected="connected" />
        <RoleRunsFields v-else-if="section === `runs`" :draft="draft" />
        <RoleToldFields v-else-if="section === `told`" :draft="draft" />
        <!-- Kept once opened: its limits wait for a Save, where the other tabs save as they go, so a look at another tab
             must not drop them. -->
        <KeepAlive>
            <RoleAccessFields
                v-if="section === `access`"
                :role-id="draft.original"
                :start-in="draft.startIn"
                @update:start-in="(folders: string[]) => (draft.startIn = folders)"
            />
        </KeepAlive>
    </div>
</template>
