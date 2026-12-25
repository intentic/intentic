<script setup lang="ts">
import { ToggleSwitch } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRepos } from "../../../models/workspace/tree/useRepos";
import HarnessProfileChoice from "../../../parts/harness/HarnessProfileChoice.vue";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import { useSandboxStorage } from "../overview/storage/useSandboxStorage";
import type { RoleDraft } from "./RoleForm.vue";
import RoleRunsOn from "./RoleRunsOn.vue";

// A role's Runs on tab: its models, the harness profile it runs as, and the repositories its conversations carry. The
// draft is the parent's, mutated in place (RoleForm.vue).

const t = useT();

const { draft } = defineProps<{ draft: RoleDraft }>();

// Few roles name a harness profile, so Simple asks only of one that does, and goes on asking until the tab is left: put
// back on Auto, the control must not go from under the press.
const advanced = usePageAdvanced();
const named = draft.harnessProfile !== undefined;
const asksHarness = computed(() => advanced.value || named || draft.harnessProfile !== undefined);

const checkoutStorage = useSandboxStorage();
const checkoutCosts = computed(() => new Map((checkoutStorage.report.value?.repositoryCheckouts ?? []).map((repo) => [repo.repo, repo.bytes])));
const largeCheckout = (repo: string): number | undefined => {
    const bytes = checkoutCosts.value.get(repo);
    return bytes !== undefined && bytes >= 1024 ** 3 ? bytes : undefined;
};

// Runs on: one switch for "every repository" (default, stored as nothing), and per-repository toggles under it when
// off. Off means absent from the checkout, not just fenced.
const { nested } = useRepos();
const setCarried = (repo: string, on: boolean): void => {
    const current = draft.carries ?? [];
    draft.carries = on ? [...new Set([...current, repo])] : current.filter((name) => name !== repo);
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <RoleRunsOn :role-id="draft.original" :own="draft.models" @placed="draft.models = []" />

        <!-- Wins over the model's own card: a job a small model does well can run lean on any model, and one that needs
             its accounts and subagents can keep the whole harness on a local one. -->
        <HarnessProfileChoice v-if="asksHarness" v-model="draft.harnessProfile" :place="{ kind: `role` }" />

        <div class="ui-field">
            <span class="ui-field-label">{{ t(`sandbox.roleForm.carries`) }}</span>
            <div class="flex flex-col gap-2">
                <label class="flex items-center justify-between gap-3">
                    <span class="flex min-w-0 flex-col">
                        <span class="text-sm text-content">{{ t(`sandbox.roleForm.everyRepository`) }}</span>
                        <span class="text-xs text-subtle">{{ t(`sandbox.roleForm.wholeWorkspaceChatNo`) }}</span>
                    </span>
                    <ToggleSwitch
                        class="shrink-0"
                        :model-value="draft.carries === undefined"
                        @update:model-value="(on: boolean) => (draft.carries = on ? undefined : [])"
                    />
                </label>
                <template v-if="draft.carries !== undefined">
                    <p v-if="nested.length === 0" class="text-xs text-subtle">
                        {{ t(`sandbox.roleForm.workspaceNoNestedRepositories`) }}
                    </p>
                    <label v-for="repo in nested" :key="repo" class="flex items-center justify-between gap-3 pl-4">
                        <span class="flex min-w-0 flex-col">
                            <span class="truncate text-sm text-content">{{ repo }}</span>
                            <span v-if="largeCheckout(repo) !== undefined" class="text-xs text-warning">{{
                                t(`sandbox.roleForm.checkoutCost`, { bytes: formatBytes(largeCheckout(repo) ?? 0) })
                            }}</span>
                        </span>
                        <ToggleSwitch
                            class="shrink-0"
                            :model-value="draft.carries.includes(repo)"
                            @update:model-value="(on: boolean) => setCarried(repo, on)"
                        />
                    </label>
                    <!-- An off repository is absent from the session tree. -->
                    <span class="text-xs text-subtle">
                        {{ t(`sandbox.roleForm.repositoryOffNotIn`) }}
                    </span>
                </template>
            </div>
        </div>
    </div>
</template>
