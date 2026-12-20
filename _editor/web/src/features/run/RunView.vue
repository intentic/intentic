<!-- THE APPS VIEW (the Run view until 2026-12-19, still at /ext/run so pins and links keep working): every app the
     repositories declare, where it runs, and what can be started where. One lane per place an app runs, the sandbox
     first and then each of the owner's computers, so a program running natively on another machine is in sight beside the
     sandbox's own servers. An app's window is its preview; its address, ports and Share are the details its row opens
     to, and every port the sandbox listens on is behind the Ports action. The repository picker at the top right narrows
     every lane to one repository, the open project to its own; a link from a repository's row in the Workspace arrives
     picked. -->
<script setup lang="ts">
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import {
    Button,
    EmptyState,
    Icon,
    Notice,
    PageAction,
    type PickerOption,
    ProjectChip,
    RepoPicker,
    type RepoPickerAll,
    RowGroup,
    SkeletonRows,
    SplitView,
    ui,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, provide, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { projectScope, setProjectScope, withinScope } from "../../app/projectScope";
import { here, page } from "../../lib/routes/links";
import { composeAgent } from "../../models/fleet/agentActions";
import { runFileFix } from "../../models/runs/runFixes";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import FixWithAgent from "../../parts/fleet/FixWithAgent.vue";
import { sectionReachable } from "../../workbench/views/registry";
import { RUN_ACTIONS, useRunActions } from "./runActions";
import RunLane from "./RunLane.vue";
import { narrowLanes, runningCount } from "./runLanes";
import { useRunLanes } from "./useRunLanes";

const t = useT();
const route = useRoute();
const router = useRouter();

// Mounted is shown: the live sandbox apps and the computers' lists are read while the view is up, and no longer.
const visible = ref(true);
const { declared, readError, repos, live, lanes: allLanes } = useRunLanes(visible);
const { openFile } = useWorkspaceTabs();

// The open project's repositories; the rest are counted on its chip.
const inProject = computed(() => repos.value.filter(({ repo }) => withinScope(repo)));
const projectHidden = computed(() => repos.value.length - inProject.value.length);

// The picked repository lives in the address (`?repo=`), so a link from the Workspace opens on it and Back works; one the
// workspace no longer has falls back to every repository.
const picked = computed<string | undefined>({
    get: () => inProject.value.find(({ repo }) => repo === route.query[`repo`])?.repo,
    set: (repo) => void router.replace({ query: { ...route.query, repo } }),
});
const lanes = computed(() => narrowLanes(allLanes.value, picked.value));
const running = computed(() => runningCount(lanes.value));

const repoOptions = computed<PickerOption[]>(() =>
    inProject.value.map(({ repo, declared: file }) => {
        const count = runningCount(allLanes.value, repo);
        const targets = file?.targets.length ?? 1;
        return {
            value: repo,
            label: repo,
            icon: `folder`,
            description: count > 0 ? t(`run.view.runningCount`, { count }, count) : t(`run.view.targetsCount`, { count: targets }, targets),
            mono: true,
        };
    }),
);
const everyRepo = computed<RepoPickerAll>(() => {
    const count = runningCount(allLanes.value);
    return { icon: `play`, description: t(`run.view.runningCount`, { count }, count) };
});

const actions = useRunActions(router, live, lanes, visible);
provide(RUN_ACTIONS, actions);

// The picked repository's file: the source of truth, opened where it is edited.
const pickedFile = computed(() => (picked.value === undefined ? undefined : declared.value?.find((entry) => entry.repo === picked.value)));
const fileName = RUN_TARGETS_FILE.split(`/`).at(-1) ?? RUN_TARGETS_FILE;
// Files that do not parse, in what is shown: said first, since a target missing from a lane is otherwise unexplained.
const broken = computed(() => (declared.value ?? []).filter((entry) => entry.error !== undefined && withinScope(entry.repo) && (picked.value ?? entry.repo) === entry.repo));

// Every port the sandbox listens on, its apps' and its own, is the Sandbox's Ports page: a detail behind the apps.
const portsLink = here(page.sandboxSettings(`ports`));
const portsShown = computed(() => sectionReachable(portsLink));

// Read: the files have answered (or failed to). Before that an empty view is only not known yet.
const read = computed(() => declared.value !== undefined || readError.value !== undefined);
const nothing = computed(() => read.value && lanes.value.length === 0 && broken.value.length === 0);

const makeRunnable = (): void => {
    if (picked.value !== undefined) {
        composeAgent(t(`preview.previewPanel.makeStartablePrompt`, { repo: picked.value }));
    }
};

const EXAMPLE = `{
  "targets": [
    { "name": "web", "command": "pnpm dev" },
    {
      "name": "app",
      "device": "my-pc",
      "build": "cargo xwin build --release --target x86_64-pc-windows-msvc",
      "artifact": "target/x86_64-pc-windows-msvc/release/app.exe"
    }
  ]
}`;
</script>

<template>
    <SplitView :title="t(`run.view.title`)" scroll="page" :scroll-key="picked">
        <template v-if="running > 0" #info>
            <span class="text-sm tabular-nums text-muted">{{ t(`run.view.runningCount`, { count: running }, running) }}</span>
        </template>

        <template #actions>
            <!-- The open project, and the way out of it: the same scope every other area narrows by. -->
            <ProjectChip :project="projectScope" :hidden="projectHidden" noun="repositories" @clear="setProjectScope(undefined)" />
            <RepoPicker v-model="picked" :repos="repoOptions" :all="everyRepo" memory="run.repo" />
            <PageAction
                v-if="pickedFile !== undefined"
                quiet
                icon="file-edit"
                :label="t(`run.view.editFile`, { file: fileName })"
                :hint="pickedFile.path"
                @click="openFile(pickedFile.path)"
            />
            <RouterLink
                v-if="portsShown"
                :to="portsLink"
                :class="ui.iconButton({ size: `lg` }, `text-base in-[.view-header]:size-7 in-[.view-header]:text-sm`)"
                :aria-label="t(`run.view.portsPage`)"
                v-tooltip.bottom="t(`run.view.portsPage`)"
            >
                <Icon name="ports" />
            </RouterLink>
        </template>

        <template #strips>
            <Notice v-if="readError !== undefined" tone="danger" size="sm">{{ readError }}</Notice>
            <Notice v-for="entry in broken" :key="entry.repo" tone="danger" size="sm">
                <span class="font-mono">{{ entry.path }}</span>: {{ entry.error }}
                <template #actions>
                    <FixWithAgent :fix="runFileFix({ repo: entry.repo, reason: entry.error!, title: t(`run.view.fileUnreadable`) })" />
                </template>
            </Notice>
            <Notice v-if="actions.sandboxFailure.value !== undefined" tone="danger" size="sm">
                {{ actions.sandboxFailure.value.text }}
                <template v-if="actions.sandboxFailure.value.fix !== undefined" #actions><FixWithAgent :fix="actions.sandboxFailure.value.fix" /></template>
            </Notice>
            <Notice v-if="actions.failure.value !== undefined" tone="danger" size="sm">{{ actions.failure.value }}</Notice>
        </template>

        <template #detail>
            <div class="flex flex-col gap-7">
                <!-- A lane as RunLane draws one: its place named over its targets, each a name, its command and its press. -->
                <RowGroup v-if="!read">
                    <template #label><span class="skeleton inline-block h-2 w-24 align-middle" /></template>
                    <SkeletonRows :rows="3" :lead="false" description control />
                </RowGroup>
                <RunLane v-for="lane in lanes" :key="lane.place" :lane="lane" :show-repo="picked === undefined" />

                <!-- Nothing says how to run it: an agent can work that out, or the file can be written by hand. -->
                <EmptyState
                    v-if="nothing"
                    icon="play"
                    :title="picked === undefined ? t(`run.view.nothingToRun`) : t(`run.view.declaresNothing`)"
                    :line="picked === undefined ? t(`run.view.nothingToRunLine`) : `${picked}/${RUN_TARGETS_FILE}`"
                >
                    <template v-if="picked !== undefined" #actions>
                        <Button tier="accent" :label="t(`preview.previewPanel.makeStartable`)" size="small" @click="makeRunnable">
                            <template #icon><Icon name="sparkles" /></template>
                        </Button>
                    </template>
                    <pre class="mx-auto mt-4 max-w-full overflow-x-auto rounded-lg bg-canvas px-3 py-2 text-left font-mono text-2xs text-content">{{ EXAMPLE }}</pre>
                </EmptyState>
            </div>
        </template>
    </SplitView>
</template>
