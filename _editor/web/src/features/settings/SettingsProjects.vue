<script setup lang="ts">
import type { ProjectClaim } from "@intentic/api-contract";
import { errorMessage } from "@intentic/base/errors";
import { useLoaded } from "@intentic/extension-api";
import { Await, Button, Notice, Row, RowGroup, RowNote, SkeletonRows, ui, useKeptForm } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useRequestAddSandbox } from "../../models/sandbox/addSandbox";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { PROJECT_SUGGESTIONS } from "../../lib/queryKeys";
import { apiClient } from "../../lib/useApi";
import { projectsRead } from "./projectsRead";
import FactsHint, { type HintFact, type HintStep } from "../../components/FactsHint.vue";

// Which of this account's sandboxes answers for which project: the directory behind account-level report routing
// (api projects/). A sandbox reports a problem about a project with `projects report`; it lands in the issues inbox of
// the sandbox named here. One sandbox per project, so claiming a project for another sandbox moves it.

const t = useT();
const client = useQueryClient();
const KEY = [`account`, `projects`];

const claims = useQuery({ queryKey: KEY, queryFn: async (): Promise<ProjectClaim[]> => (await apiClient.projects.list()).claims });
const { sandboxes, listAnswered, active } = useSandbox();
const owned = computed(() => sandboxes.value.filter((sandbox) => sandbox.tier === `owner`));
// A claim names a sandbox the reader owns, so an account with none (a new one, a guest's) is offered the way to one
// where the form would be: a form with an empty picker and a button that never lights led nowhere.
const ownsNone = computed(() => listAnswered.value && owned.value.length === 0);
const addSandbox = useRequestAddSandbox();

// What the open sandbox's repos could claim, from their remotes, less what the account claims already: one press each.
// Read only from a sandbox the reader owns and whose daemon serves the route; anything else offers none.
const suggestible = computed(() => active.value?.tier === `owner` && supportsRoute(`account.suggestProjects`));
const { query: suggestionsQuery, loaded: suggestionsRead } = useSandboxQuery({
    queryKey: PROJECT_SUGGESTIONS.of(),
    queryFn: async () => (await sandboxRpc.account.suggestProjects()).projects,
    enabled: suggestible,
});
const suggestions = computed(() => {
    const claimed = new Set((claims.data.value ?? []).map((row) => row.project));
    return (suggestionsQuery.data.value ?? []).filter((name) => !claimed.has(name));
});

const claimsRead = useLoaded(() => ({
    data: claims.data.value,
    error: claims.error.value === null ? undefined : errorMessage(claims.error.value),
    fetching: claims.isFetching.value,
    wanted: true,
    retry: () => void claims.refetch(),
}));
const listed = computed(() => projectsRead(claimsRead.value, suggestionsRead.value));

const { words: project, clear: clearProject } = useKeptForm(`account.project`, () => ``);
// The sandbox a claim goes to: the one picked, else the first the reader owns. The picker shows that default rather than
// a blank field that a claim then quietly filled in.
const picked = ref(``);
const sandboxId = computed({
    get: () => (owned.value.some((sandbox) => sandbox.id === picked.value) ? picked.value : (owned.value[0]?.id ?? ``)),
    set: (id: string) => {
        picked.value = id;
    },
});
const busy = ref(false);
const failure = ref<string | undefined>();

const nameOf = (claim: ProjectClaim): string => owned.value.find((sandbox) => sandbox.id === claim.sandboxId)?.name ?? claim.sandboxName;

const run = async (task: () => Promise<{ claims: ProjectClaim[] }>): Promise<void> => {
    busy.value = true;
    failure.value = undefined;
    try {
        client.setQueryData(KEY, (await task()).claims);
    } catch (error) {
        failure.value = errorMessage(error);
    } finally {
        busy.value = false;
    }
};

const claim = async (): Promise<void> => {
    const chosen = sandboxId.value;
    if (busy.value || project.value.trim() === `` || chosen === ``) {
        return;
    }
    await run(() => apiClient.projects.claim({ sandboxId: chosen, project: project.value.trim() }));
    if (failure.value === undefined) {
        clearProject();
    }
};

const release = (name: string): Promise<void> => run(() => apiClient.projects.release({ project: name }));

// A suggestion claimed for the sandbox it came from, the open one.
const claimSuggested = (name: string): Promise<void> => {
    const here = active.value?.id;
    return here === undefined || busy.value ? Promise.resolve() : run(() => apiClient.projects.claim({ sandboxId: here, project: name }));
};

// The (i) beside the group's name: where a report travels, then what a project is and the rules a claim follows.
const hintSteps = computed<readonly HintStep[]>(() => [
    { icon: `box`, label: t(`settings.settingsProjects.hint.anySandbox`) },
    // The command itself, which no language translates.
    { icon: `terminal`, label: `projects report`, code: true },
    { icon: `exclamation-circle`, label: t(`settings.settingsProjects.hint.claimedInbox`), good: true },
]);
const hintFacts = computed<readonly HintFact[]>(() => [
    { icon: `clone`, text: t(`settings.settingsProjects.hint.grouped`) },
    { icon: `github`, text: t(`settings.settingsProjects.hint.isRepository`, { example: `github.com/acme/app` }) },
    { icon: `arrow-right`, text: t(`settings.settingsProjects.hint.onePerProject`) },
]);
const notice = computed(() => (failure.value === undefined ? undefined : { tone: `danger` as const, title: t(`settings.settingsProjects.failed`), detail: failure.value }));
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup :label="t(`settings.section.projects`)">
            <!-- What a claim does is the (i)'s headline, with where a report travels and the rules a claim follows under
                 it; the list itself starts with the list. An empty one says what it is for, the one time that helps. -->
            <template #info>
                <FactsHint
                    :label="t(`settings.explainers.about`, { name: t(`settings.section.projects`) })"
                    :title="t(`settings.settingsProjects.whatFor`)"
                    :lane="t(`settings.settingsProjects.hint.lane`)"
                    :steps="hintSteps"
                    :facts="hintFacts"
                />
            </template>
            <!-- The form below never waits on the list. -->
            <Await :of="listed" imprint="settings.projects">
                <template #default>
                    <RowNote v-if="(claims.data.value ?? []).length === 0 && suggestions.length === 0" variant="empty">{{
                        ownsNone ? t(`settings.settingsProjects.noSandbox`) : t(`settings.settingsProjects.none`)
                    }}</RowNote>
                    <div v-if="(claims.data.value ?? []).length > 0" class="divide-y divide-line-subtle">
                        <Row v-for="row in claims.data.value" :key="row.project" icon="folder" :title="row.project">
                            <template #meta>
                                <!-- The sandbox its reports land in, as the group's (i) draws it. -->
                                <span class="flex min-w-0 items-center gap-1">
                                    <Icon name="box" class="shrink-0" aria-hidden="true" />
                                    <span class="min-w-0 truncate">{{ nameOf(row) }}</span>
                                </span>
                            </template>
                            <template #control>
                                <Button
                                    :label="t(`settings.settingsProjects.release`)"
                                    size="small"
                                    tier="quiet"
                                    tone="danger"
                                    :disabled="busy"
                                    @click="release(row.project)"
                                />
                            </template>
                        </Row>
                    </div>
                    <div v-if="suggestions.length > 0" class="divide-y divide-line-subtle" data-project-suggestions>
                        <!-- The press names the sandbox it claims for, which is what sets these apart from the claimed ones above. -->
                        <Row v-for="name in suggestions" :key="name" icon="folder" :title="name">
                            <template #control>
                                <Button
                                    :label="t(`settings.settingsProjects.claimFor`, { sandbox: active?.name ?? `` })"
                                    size="small"
                                    tier="quiet"
                                    :disabled="busy"
                                    @click="claimSuggested(name)"
                                />
                            </template>
                        </Row>
                    </div>
                </template>
                <template #fallback>
                    <div role="status" aria-busy="true" class="divide-y divide-line-subtle">
                        <SkeletonRows :rows="2" meta />
                    </div>
                </template>
            </Await>
            <RowNote variant="block">
                <div class="flex flex-col gap-3">
                    <Notice v-if="notice" :of="notice" />
                    <Button v-if="ownsNone" size="small" tier="accent" class="self-center" :label="t(`home.firstRun.create`)" @click="addSandbox">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <form v-else class="flex flex-wrap items-center gap-2" @submit.prevent="claim">
                        <input
                            v-model="project"
                            type="text"
                            autocomplete="off"
                            autocapitalize="none"
                            spellcheck="false"
                            inputmode="url"
                            :aria-label="t(`settings.settingsProjects.project`)"
                            :placeholder="t(`settings.settingsProjects.projectPlaceholder`)"
                            :class="ui.input({ size: `sm` }, `min-w-56 flex-1`)"
                        />
                        <select v-model="sandboxId" :aria-label="t(`settings.settingsProjects.sandbox`)" :class="ui.input({ size: `sm` }, `w-auto`)">
                            <option v-for="sandbox in owned" :key="sandbox.id" :value="sandbox.id">{{ sandbox.name }}</option>
                        </select>
                        <Button
                            tier="accent"
                            type="submit"
                            size="small"
                            :label="t(`settings.settingsProjects.claim`)"
                            :loading="busy"
                            :disabled="busy || owned.length === 0 || project.trim() === ``"
                            class="shrink-0"
                        />
                    </form>
                </div>
            </RowNote>
        </RowGroup>
    </div>
</template>
