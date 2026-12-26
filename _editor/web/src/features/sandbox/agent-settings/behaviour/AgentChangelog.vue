<script setup lang="ts">
import { Notice, ResponsiveOverlay, Row, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, shallowRef } from "vue";
import RepositoryTicks from "../../../../components/pick/RepositoryTicks.vue";
import ValuePress from "../../../../components/pick/ValuePress.vue";
import { SANDBOX_SETTINGS_KEY, useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { useRepos } from "../../../../models/workspace/tree/useRepos";
import { namedRepositories } from "./agentChangelog";
import ChangelogExplainer from "./explainers/ChangelogExplainer.vue";

// Per-repo choice of whether a commit gets a release note; the only place this feature turns on. A commit
// message's style is learned from repo history, but a release note has nothing to learn from, so it needs an
// explicit per-repo choice. Off by default: no repo changes until picked here.
//
// One row like every block beside it: the repositories that are on are its value, and the value opens the ticks. Until
// 2026-12-26 every repository stood under the row as a chip, so the one that was on had to be found among the ten that
// were not; before that each was a row with a switch of its own. A workspace with no repository but its own has nothing
// to pick between, and gets the switch.

const t = useT();

const { settings, patch, refusal } = inject(SANDBOX_SETTINGS_KEY, useSandboxSettings, true);
// The setting is the sandbox's, so every repository in it, whichever project is open: a list cut to the project could
// read as off while another's is on.
const { all, known } = useRepos();

const kept = computed<readonly string[]>(() => settings.value?.changelogRepos ?? []);
// `root` is the workspace's own repository. Until the list is read, the ones the setting names are all there is to say.
const repos = computed<readonly string[]>(() => (known.value ? [`root`, ...all.value] : kept.value));
// Only repositories that still exist, so a stale name left in the settings is neither named nor counted.
const on = computed(() => repos.value.filter((repo) => kept.value.includes(repo)));
const every = computed(() => known.value && on.value.length === repos.value.length);
const alone = computed(() => known.value && all.value.length === 0);

const title = computed(() => t(`sandbox.agentChangelog.releaseNotesInCommits`));
const nameOf = (repo: string): string => (repo === `root` ? t(`sandbox.agentChangelog.workspaceRepository`) : repo);
const value = computed(() => {
    if (settings.value === undefined) {
        return { names: `…`, more: 0 };
    }
    if (on.value.length === 0) {
        return { names: t(`sandbox.agentChangelog.off`), more: 0 };
    }
    return every.value
        ? { names: t(`sandbox.roleForm.everyRepository`), more: 0 }
        : namedRepositories(on.value, repos.value, t(`sandbox.agentChangelog.workspaceRepository`));
});
// What is folded into a count is still said in full to a screen reader.
const spoken = computed(() => (value.value.more > 0 ? on.value.map(nameOf).join(`, `) : value.value.names));

// Computed from the current list, not a delta, so quick ticks on two different repos don't clobber each other.
const setRepos = (some: readonly string[], ticked: boolean): void =>
    patch({ changelogRepos: ticked ? [...new Set([...kept.value, ...some])] : kept.value.filter((repo) => !some.includes(repo)) });

const anchor = shallowRef<HTMLElement>();
const toggle = (press: HTMLElement): void => {
    anchor.value = anchor.value === undefined ? press : undefined;
};
const setOpen = (open: boolean): void => {
    if (!open) {
        anchor.value = undefined;
    }
};
</script>

<template>
    <RowGroup data-setting="agent-changelog" :label="t(`sandbox.agentChangelog.changelog`)">
        <template #info><ChangelogExplainer /></template>
        <Row icon="book" :title>
            <template #control>
                <ToggleSwitch
                    v-if="alone"
                    :model-value="every"
                    :disabled="settings === undefined"
                    @update:model-value="(ticked: boolean) => setRepos(repos, ticked)"
                />
                <ValuePress
                    v-else
                    :open="anchor !== undefined"
                    :disabled="settings === undefined || !known"
                    :aria-label="`${title}: ${spoken}`"
                    @press="toggle"
                >
                    <span class="min-w-0 truncate">{{ value.names }}</span>
                    <span v-if="value.more > 0" class="shrink-0 tabular-nums text-subtle">+{{ value.more }}</span>
                </ValuePress>
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
        <ResponsiveOverlay :model-value="anchor !== undefined" :anchor="anchor" :header="title" side="bottom" cross="end" @update:model-value="setOpen">
            <RepositoryTicks
                :repos
                :held="on"
                :every
                :name-of="nameOf"
                @every="(ticked) => setRepos(repos, ticked)"
                @set="(repo, ticked) => setRepos([repo], ticked)"
            />
        </ResponsiveOverlay>
    </RowGroup>
</template>
