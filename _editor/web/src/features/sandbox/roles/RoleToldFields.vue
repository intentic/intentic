<script setup lang="ts">
import { TURN_BRIEFING_NOTES } from "@intentic/sandbox-contract/schemas/roles";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import RoleBriefingFields from "./RoleBriefingFields.vue";
import type { RoleDraft } from "./RoleForm.vue";
import RolePromptFields from "./RolePromptFields.vue";
import RoleSkillFields from "./RoleSkillFields.vue";
import { useRoleKit } from "./useRoleKit";

// A role's What it is told tab, in the order the model reads it: its system prompt, the skills only it has, then the notes
// the sandbox sends ahead of each message (RoleToldExplainer.vue draws the stack). The draft is the parent's, mutated in
// place (RoleForm.vue); the prompt and the skills are the role's kit, one read for both.

const t = useT();

const { draft } = defineProps<{ draft: RoleDraft }>();

const reads = useRoleKit(() => draft.original);
const { loaded } = reads;
const unread = computed(() => {
    const now = loaded.value;
    return now.state === `failed`
        ? { detail: now.error, retry: now.retry }
        : now.state === `ready` && now.refreshError !== undefined
          ? { detail: now.refreshError, retry: undefined }
          : undefined;
});

// Few roles go without a note, so Simple lists them only for one that does, and goes on listing them until the tab is
// left: the last one switched back on must not take the list from under the press.
const advanced = usePageAdvanced();
const drops = computed(() => TURN_BRIEFING_NOTES.some((note) => draft.omitNotes.includes(note.id)));
const dropped = drops.value;
const listsNotes = computed(() => advanced.value || dropped || drops.value);
</script>

<template>
    <div class="flex flex-col gap-6">
        <Notice
            v-if="unread !== undefined"
            :of="{
                tone: `danger`,
                title: t(`sandbox.roleKitFields.couldntReadKit`),
                detail: unread.detail,
                action: unread.retry === undefined ? undefined : { label: t(`ui.action.tryAgain`), run: unread.retry },
            }"
        />
        <RolePromptFields
            :role-id="draft.original"
            :label="draft.label"
            :mode="draft.systemPromptMode"
            :reads="reads"
            @update:mode="(next) => (draft.systemPromptMode = next)"
        />
        <!-- A list that could not be read is said above once, never drawn as a role with no skills. -->
        <RoleSkillFields v-if="loaded.state === `ready` || loaded.state === `waiting`" :key="draft.original" :reads="reads" />
        <RoleBriefingFields v-if="listsNotes" :omitted="draft.omitNotes" />
    </div>
</template>
