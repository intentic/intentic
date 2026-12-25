<script setup lang="ts">
import { computed } from "vue";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import type { RoleDraft } from "./RoleForm.vue";
import RoleRunsOn from "./RoleRunsOn.vue";
import RoleHarness from "./runs/RoleHarness.vue";
import RoleRepositories from "./runs/RoleRepositories.vue";

// A role's Runs on tab: the model its chats run on, the repositories in its checkout, how much of the harness it gets,
// and each automation wearing it with a model of its own. The draft is the parent's, mutated in place (RoleForm.vue).

const { draft } = defineProps<{ draft: RoleDraft }>();

// Few roles name a harness profile, so Simple asks only of one that does, and goes on asking until the tab is left: put
// back on Auto, the control must not go from under the press.
const advanced = usePageAdvanced();
const named = draft.harnessProfile !== undefined;
const asksHarness = computed(() => advanced.value || named || draft.harnessProfile !== undefined);
</script>

<template>
    <RoleRunsOn :role-id="draft.original" :own="draft.models" @placed="draft.models = []">
        <RoleRepositories v-model="draft.carries" />
        <!-- Wins over the model's own card: a job a small model does well can run lean on any model, and one that needs its
             accounts and subagents can keep the whole harness on a local one. -->
        <RoleHarness v-if="asksHarness" v-model="draft.harnessProfile" />
    </RoleRunsOn>
</template>
