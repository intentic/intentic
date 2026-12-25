<script setup lang="ts">
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import { computed } from "vue";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import RoleBriefingFields from "./RoleBriefingFields.vue";
import type { RoleDraft } from "./RoleForm.vue";
import RoleKitFields from "./RoleKitFields.vue";

// A role's What it is told tab: its system prompt and own skills (its kit), then the notes the sandbox sends ahead of
// each message. The draft is the parent's, mutated in place (RoleForm.vue).

const { draft } = defineProps<{ draft: RoleDraft }>();

// Few roles go without a note, so Simple lists them only for one that does, and goes on listing them until the tab is
// left: the last one switched back on must not take the list from under the press.
const advanced = usePageAdvanced();
const dropped = draft.omitNotes.length > 0;
const listsNotes = computed(() => advanced.value || dropped || draft.omitNotes.length > 0);
</script>

<template>
    <div class="flex flex-col gap-6">
        <RoleKitFields
            :role-id="draft.original"
            :mode="draft.systemPromptMode"
            @update:mode="(next: SystemPromptMode | undefined) => (draft.systemPromptMode = next)"
        />
        <RoleBriefingFields v-if="listsNotes" :omitted="draft.omitNotes" />
    </div>
</template>
