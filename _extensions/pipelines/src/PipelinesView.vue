<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { CiForgetParam, CiMainFailure, CiRepo, CiRunParam, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { ciFixTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { CiFix } from "./fixes/ciFixes";
import {
    Await,
    Icon,
    Notice,
    noticeOf,
    PageAction,
    type PickerGroup,
    type PickerOption,
    RepoPicker,
    type RepoPickerAll,
    RowGroup,
    RowNote,
    SplitView,
    toneFill,
    useDevice,
    useNarrow,
    type AgentRunBooking,
    type AgentRunChoice,
    type TallyItem,
    ProjectChip,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { z } from "zod";
import { branchFixes, branchKey, fixesByRun, ownerStepOf, pushOf } from "./fixes/ciFixes";
import { arrivesOpen, openFailures, releaseFailures, supersededBy } from "./ciStreaks";
import { useCiFixes } from "./fixes/useCiFixes";
import { useVerdictRefresh } from "./fixes/useRunVerdict";
import { useFailureHistory } from "./useFailureHistory";
import MainFailureBanner from "./fixes/MainFailureBanner.vue";
import { coveredRuns, dispatchKey, forgetKey, leadsRows, mainFailuresOf, type MainFailureView } from "./fixes/mainFailures";
import PipelineRunRow from "./PipelineRunRow.vue";
import PipelinesSkeleton from "./PipelinesSkeleton.vue";
import PipelinesTally from "./PipelinesTally.vue";
import RunnersSection from "./runners/RunnersSection.vue";
import { type RepoStanding, repoStandings, standingNote } from "./repoStandings";
import { host } from "./host";
import { usePipelines } from "./usePipelines";
import { t } from "./i18n.js";

// A DevOps-grade CI dashboard: a picker in the title row's corner scopes the board to one repository or all of them,
// counts ride the title row, runs group by repo, and each row auto-fetches its jobs and renders an inline
// connected-circles graph. A stage circle pops job details; the chevron expands the full job flow. A main-line branch
// that is failing says so once at the head of its repository's runs, with the one fix agent the daemon put on it.

const api = host();
const { repos: allRepos, runs: allRuns, failures: allFailures, ownerSteps, pushes, loaded, rerun, cancel, dispatch, forget, fix } = usePipelines();
// The open project's rows only (api.workspace.inProject): runs come from the CI routes, not from repos(), so the view
// narrows them itself and says on its chip how many repositories it put out of sight.
const repos = computed(() => allRepos.value.filter((repo) => api.workspace.inProject(repo.repo)));
const runs = computed(() => allRuns.value.filter((run) => api.workspace.inProject(run.repo)));
const failures = computed(() => allFailures.value.filter((failure) => api.workspace.inProject(failure.repo)));
const projectHidden = computed(() => allRepos.value.length - repos.value.length);

// Repository scope lives in the URL query, not a mirrored ref, so it's linkable and Back/Forward work. A repo the
// workspace no longer maps resolves against current standings and falls back to the whole board.
// Recomputed with each poll of the runs, so a branch that goes quiet (ciStreaks.ts) drops out at the next one.
const standings = computed(() => repoStandings(repos.value, runs.value, Date.now()));
const scope = computed(() => standings.value.find((standing) => standing.repo.repo === api.route.query()[`repo`]));
// <RepoPicker memory> remembers the pick across visits: the rail tile opens this view at its bare address, which would
// otherwise throw the pick away on every return.
const scopeRepo = computed<string | undefined>({
    get: () => scope.value?.repo.repo,
    set: (value) => api.route.setQuery({ repo: value }),
});

// Under 'all repositories', a runless repo with no hook warning is dropped from the body (picker row only); one with a
// warning stays, to explain the silence. Scoping to one repository always shows it, empty state included.
const sections = computed(() => (scope.value === undefined ? standings.value.filter((standing) => !standing.silent) : [scope.value]));
const scopedRuns = computed<readonly PipelineRun[]>(() => (scope.value === undefined ? runs.value : scope.value.runs));

// Repository choice lives in the title row's corner like every repo-scoped view's, so the wide job-graph body isn't
// squeezed by permanent chrome. The failing-branch count survives as the picker row's own annotation.
const repoOption = (standing: RepoStanding): PickerOption => ({
    value: standing.repo.repo,
    label: standing.repo.repo,
    // Vendor glyph, not a folder: the host decides where runs come from and where 'open pipelines' lands.
    icon: standing.repo.host,
    // Full standing, not just a count; `standingNote` leads with failing branches, the part truncation keeps.
    description: standingNote(standing),
    mono: true,
});

// Empty groups are the picker's to drop.
const repoOptions = computed<PickerGroup[]>(() => [
    { options: standings.value.filter((standing) => !standing.silent).map(repoOption) },
    { label: t(`pipelinesView.noRunsYet2`), options: standings.value.filter((standing) => standing.silent).map(repoOption) },
]);

const everyRepo = computed<RepoPickerAll>(() => {
    const failing = standings.value.reduce((sum, standing) => sum + standing.failing, 0);
    return {
        icon: `bolt`,
        description: failing === 0 ? t(`extension.nothingFailing`) : t(`extension.branchCountFailing`, { count: failing }, failing),
    };
});

// Which jobs keep breaking; no extra requests, the rows already load these same job lists.
const { recurring } = useFailureHistory(scopedRuns);
// job name → how many runs it has been failing, for the branch a given row belongs to.
const recurringByBranch = computed(() => {
    const map = new Map<string, Map<string, number>>();
    for (const item of recurring.value) {
        const key = `${item.repo}\n${item.branch}`;
        const jobs = map.get(key) ?? new Map<string, number>();
        jobs.set(item.job, item.runs);
        map.set(key, jobs);
    }
    return map;
});
const recurringFor = (run: PipelineRun): ReadonlyMap<string, number> => recurringByBranch.value.get(`${run.repo}\n${run.branch}`) ?? new Map();

// Which failed rows still carry an open problem, so only one gets a primary 'Fix with agent' per breakage: a branch's head
// commit's failures, and each release workflow's newest failure (ciStreaks.ts, releaseFailures). Read off every run, not
// the scoped ones: a branch's history doesn't change with the repository filter.
const open = computed(() => new Set([...openFailures(runs.value), ...releaseFailures(runs.value)]));
const superseded = computed(() => supersededBy(runs.value));

// Which failed rows already have an agent, and its fate; read off every run for the same cross-run reason as above.
// Joined by the derived conversation id (ciFixes.ts); only fetched when a run has failed or a main line is failing.
const fixesWanted = computed(() => runs.value.some((run) => run.status === `failed`) || failures.value.length > 0);
const { agents, invalidate: refreshFixes } = useCiFixes(fixesWanted);
const refreshVerdict = useVerdictRefresh();
// The HTTP status a refused press carries, when the sandbox answered it.
const AnsweredSchema = z.object({ status: z.number() });
const fixByRun = computed(() => fixesByRun(runs.value, agents.value));

// Failing main lines with their one fix agent each, joined by the fixer's own id rather than a run's (mainFailures.ts).
const mainFailures = computed(() => mainFailuresOf(failures.value, agents.value, runs.value, ownerSteps.value));
const mainFailuresOfRepo = (repo: string) => mainFailures.value.filter((view) => view.failure.repo === repo);
// Branches whose banner holds the fix (leadsRows): its press or its working agent is the breakage's one fix control, so
// the rows under it offer none of their own.
const bannerBranches = computed(() => new Set(mainFailures.value.filter(leadsRows).map((view) => `${view.failure.repo}\n${view.failure.branch}`)));
// Branch's fix, for rows with none of their own; stops the newest failed row offering a second agent.
const fixByBranch = computed(() => branchFixes(fixByRun.value));
// A row with its own agent never also carries the branch pointer to itself, and only a failed row carries it at all: it
// is there to hold back a second Fix, which a passing or running row never offers, and on the passing run a branch
// failed after it would read as an agent working on that run.
const branchFixFor = (run: PipelineRun): CiFix | undefined =>
    run.status !== `failed` || fixByRun.value.has(run) ? undefined : fixByBranch.value.get(branchKey(run));

// Rows that default open: a branch's newest commit still running, or a failure it left open (`arrivesOpen`). Off every
// run, not the scoped ones, for the same cross-repo reason as `open`.
const autoOpen = computed(() => arrivesOpen(runs.value));

// Each repository's runs as the board lays them out: every failing main line as one block holding the runs it speaks for
// (coveredRuns), joined to its header by a drawn lane, then the rest in time order. A run sits in one place only.
interface RepoBoard {
    readonly incidents: readonly { readonly view: MainFailureView; readonly covered: readonly PipelineRun[] }[];
    readonly rest: readonly PipelineRun[];
}
const boards = computed(
    () =>
        new Map(
            sections.value.map((standing): [string, RepoBoard] => {
                const incidents = mainFailuresOfRepo(standing.repo.repo).map((view) => ({
                    view,
                    covered: coveredRuns(view.failure, standing.runs, superseded.value),
                }));
                const inside = new Set(incidents.flatMap((incident) => incident.covered));
                return [standing.repo.repo, { incidents, rest: standing.runs.filter((run) => !inside.has(run)) }];
            }),
        ),
);
const boardOf = (standing: RepoStanding): RepoBoard => boards.value.get(standing.repo.repo) ?? { incidents: [], rest: standing.runs };

// One row's whole binding, so a row inside an incident and one below it can never be drawn from different facts. A
// row inside an incident is failing now by the daemon's word, so it never claims a later commit superseded it: that
// commit passed a different workflow.
const rowProps = (run: PipelineRun, covered = false) => ({
    run,
    busy: busy.value,
    recurring: recurringFor(run),
    open: open.value.has(run),
    superseded: covered ? undefined : superseded.value.get(run),
    autoOpen: autoOpen.value.has(run),
    fix: fixByRun.value.get(run),
    ownerStep: ownerStepOf(fixByRun.value.get(run), ownerSteps.value),
    pushed: pushOf(fixByRun.value.get(run), pushes.value) !== undefined,
    branchFix: branchFixFor(run),
    ledByBanner: bannerBranches.value.has(`${run.repo}\n${run.branch}`),
});

// One link per repo, pointed at its pipeline list, not the vendor's front door or the project page. Completes a ladder:
// one run's URL, this repo's pipelines, the repo itself (the group's #info line).
const ciUrl = (repo: CiRepo): string => (repo.host === `github` ? `${repo.url}/actions` : `${repo.url}/-/pipelines`);

// Summary counts, worst first; `passed` renders even at zero, or a fully quiet board reads as broken rather than quiet.
const counts = computed<TallyItem[]>(() => {
    const c = { queued: 0, running: 0, success: 0, failed: 0, other: 0 };
    for (const run of scopedRuns.value) {
        if (run.status === `queued`) {
            c.queued++;
        } else if (run.status === `running`) {
            c.running++;
        } else if (run.status === `success`) {
            c.success++;
        } else if (run.status === `failed`) {
            c.failed++;
        } else {
            c.other++;
        }
    }
    return [
        { label: `failed`, value: c.failed, variant: `danger` },
        { label: `running`, value: c.running, variant: `info` },
        // Kept separate from `running`: '4 running' must never silently include queued work. Zero shows no chip.
        { label: `queued`, value: c.queued, variant: `neutral` },
        { label: `passed`, value: c.success, variant: `success`, always: true },
        { label: `other`, value: c.other, variant: `neutral` },
    ];
});

const successRate = computed(() => {
    const terminal = scopedRuns.value.filter((r) => r.status === `success` || r.status === `failed`);
    if (terminal.length === 0) {
        return undefined;
    }
    return Math.round((terminal.filter((r) => r.status === `success`).length / terminal.length) * 100);
});

// On the title row when the pane fits title, counts, rate and picker together (44rem, the width <SplitView> folds at);
// narrower, it moves above the list. Measured off the body, not the window: the body is what a ref can reach.
const TALLY_AT_REM = 44;
const body = ref<HTMLElement | undefined>(undefined);
const { mobile } = useDevice();
const narrowBoard = useNarrow(body, TALLY_AT_REM);

const actionKey = (run: PipelineRun): string => `${run.host}:${run.project}:${run.runId}`;
const busy = ref<string | undefined>();
const actionError = ref<string | undefined>();

// One press at a time, under the key its control reads `busy` by; a refusal is said above the board.
const pressed = async (key: string, press: () => Promise<object>): Promise<void> => {
    busy.value = key;
    actionError.value = undefined;
    try {
        await press();
    } catch (failure) {
        actionError.value = errorMessage(failure);
    } finally {
        busy.value = undefined;
    }
};
const act = (run: PipelineRun, action: typeof rerun | typeof cancel): Promise<void> => pressed(actionKey(run), () => action.mutateAsync(run));
// A failing main line's own presses (MainFailureBanner): its workflow started afresh on the branch, and one workflow,
// or with none named the whole failure, let go of.
const dispatchRun = (run: CiRunParam): Promise<void> => pressed(dispatchKey(run), () => dispatch.mutateAsync(run));
const forgetWorkflow = (failure: Pick<CiMainFailure, "repo" | "branch">, workflow: string | undefined): Promise<void> => {
    const param: CiForgetParam = { repo: failure.repo, branch: failure.branch };
    if (workflow !== undefined) {
        param.workflow = workflow;
    }
    return pressed(forgetKey(failure, workflow), () => forget.mutateAsync(param));
};

// `pick` is set only via the caret beside the row's button; the ordinary path opens on the sandbox's agent-run list.
// `resume` is the verb that caret's panel was ended with over an attempt that already exists (Continue / Start over).
// `booking` is the button's: its model's allowance is spent, so the agent opens now with its task booked for the reopen.
// The press opens the agents board at once (`chat.launchAgent`), not once the sandbox answers: it reads the failed jobs'
// logs before any agent exists, seconds the board used to sit through looking as if the press had not taken. A card
// there stands in for the agent with the title it will wear, says what it waits on, and says a refusal.
const fixRun = async (
    run: PipelineRun,
    pick: AgentRunChoice | undefined,
    resume: FixResume | undefined,
    booking: AgentRunBooking | undefined,
    force?: boolean,
): Promise<void> => {
    busy.value = actionKey(run);
    actionError.value = undefined;
    try {
        await api.chat.launchAgent({ title: ciFixTitle(run), note: t(`pipelinesView.readingLogs`) }, () =>
            fix.mutateAsync({ run, pick, mode: resume, booking, force }),
        );
        // Not awaited: the row reads 'Agent working' on the reader's way back without waiting for the next poll.
        void refreshFixes();
    } catch (failure) {
        // Said on the board's card already; here too, for a reader back on this board before it answered.
        actionError.value = errorMessage(failure);
        // Refused as no code failure (412) before its row knew: asked again, the row turns to Re-run and Fix anyway.
        if (AnsweredSchema.safeParse(failure).data?.status === 412) {
            void refreshVerdict(run);
        }
    } finally {
        busy.value = undefined;
    }
};
</script>

<template>
    <!-- `scroll="page"`: this body is a report read top-down once, not a document paired with an index worth preserving position in.
         `width="full"`: a run's stages run sideways, so the page takes the whole screen as the agents board does. -->
    <SplitView :title="t(`pipelinesView.pipelines`)" scroll="page" :scroll-key="scopeRepo" width="full">
        <!-- Pipeline totals belong in the information slot, not the action group. -->
        <template #info>
            <!-- `min-w-0 flex-1`: the tally is what gives here. Absent with no runs at all, where the body's own empty-state
                 sentence is the whole answer, and for a board that never answered, which its body says. -->
            <Await v-if="!narrowBoard && loaded.state !== `failed`" :of="loaded" imprint="pipelines.tally">
                <PipelinesTally v-if="scopedRuns.length > 0" :items="counts" :rate="successRate" class="min-w-0 flex-1" />
                <template #fallback><PipelinesTally skeleton class="min-w-0 flex-1" /></template>
            </Await>
        </template>

        <template #actions>
            <!-- The open project, and the way out of it: the same scope every other area narrows by. -->
            <ProjectChip
                :project="api.workspace.project()"
                :hidden="projectHidden"
                noun="repositories"
                @clear="api.workspace.setProject(undefined)"
            />
            <RepoPicker v-model="scopeRepo" :repos="repoOptions" :all="everyRepo" memory="pipelines.repo" />
            <!-- No `hint`: the glyph already names the vendor, the label already names the project. A phone has no label for
                 them, and each group's head leads to its own repository. -->
            <PageAction
                v-for="standing in mobile ? [] : sections"
                :key="standing.repo.repo"
                :icon="standing.repo.host"
                :label="t(`pipelinesView.openPipelines`, { project: standing.repo.project })"
                :href="ciUrl(standing.repo)"
            />
        </template>

        <template #strips>
            <!-- A board that never answered says so in its body; up here, only one whose last answer still stands. -->
            <Notice v-if="loaded.state === `ready` && loaded.refreshError" :of="noticeOf(loaded.refreshError)" />
            <Notice v-if="actionError" :of="noticeOf(actionError)" />
        </template>

        <template #detail>
            <!-- No scroller or `min-h-0 flex-1`: nothing clamps this, so the column is as tall as its runs. -->
            <div ref="body" class="flex flex-col">
                <!-- Narrow headers move orientation text above the list. Remembered apart from the title row's, whose margins differ. -->
                <Await v-if="narrowBoard && loaded.state !== `failed`" :of="loaded" imprint="pipelines.tally.narrow">
                    <PipelinesTally v-if="scopedRuns.length > 0" :items="counts" :rate="successRate" class="mb-5" />
                    <template #fallback><PipelinesTally skeleton class="mb-5" /></template>
                </Await>

                <!-- Also covers the window before the sandbox handshake unblocks the fetch. -->
                <Await :of="loaded" imprint="pipelines.board" :label="t(`pipelinesSkeleton.loadingPipelines`)">
                    <template #fallback><PipelinesSkeleton /></template>
                    <!-- Straight into the body's column: <Await> lays its answer out through `display: contents` wrappers. -->
                    <!-- Above the runs on purpose: the list says a repo failed again; this says which job keeps failing. One
                         tinted line, label then each job with its count: a bordered box of chips was a card of cards over
                         the board's own cards, taller than what it said. -->
                    <div
                        v-if="recurring.length > 0"
                        data-recurring
                        :class="toneFill(`danger`, `soft`, `mb-5 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-lg px-4 py-2.5`)"
                    >
                        <span class="text-sm font-semibold text-content">{{ t(`pipelinesView.failingRepeatedly`) }}</span>
                        <span
                            v-for="item in recurring"
                            :key="`${item.repo}:${item.branch}:${item.job}`"
                            class="inline-flex items-baseline gap-1.5 text-xs"
                            v-tooltip.top="{
                                title: t(`pipelinesView.keepsFailing`),
                                tone: `danger`,
                                rows: [
                                    { label: t(`tip.repo`), value: item.repo },
                                    { label: t(`tip.branch`), value: item.branch },
                                    { label: t(`tip.failedRuns`), value: item.runs },
                                ],
                            }"
                        >
                            <span class="font-mono font-medium text-danger">{{ item.job }}</span>
                            <span class="text-subtle">{{ t(`pipelinesView.runs`, { runs: item.runs }) }}</span>
                        </span>
                    </div>

                    <!-- Per-repo sections, worst first. -->
                    <div class="flex flex-col gap-6">
                        <RowGroup v-for="standing in sections" :key="standing.repo.repo" :label="standing.repo.repo">
                            <template #info>
                                <!-- This link opens the repository, not its pipelines. -->
                                <a
                                    :href="standing.repo.url"
                                    target="_blank"
                                    rel="noopener"
                                    class="touch-target flex items-center gap-1.5 text-subtle hover:text-link"
                                    v-tooltip.top="t(`pipelinesView.openRepo`)"
                                >
                                    <Icon :name="standing.repo.host" />
                                    <span class="truncate font-mono text-2xs">{{ standing.repo.project }}</span>
                                </a>
                            </template>

                            <!-- Above the group's runs, a card each: every failing main line as one incident, holding the runs
                                 it is about. In the group's `lead`, not its list, so it never reads as one more run. -->
                            <template v-if="boardOf(standing).incidents.length > 0" #lead>
                                <MainFailureBanner
                                    v-for="incident in boardOf(standing).incidents"
                                    :key="`${incident.view.failure.repo}:${incident.view.failure.branch}`"
                                    :view="incident.view"
                                    :covered="incident.covered"
                                    :runs="standing.runs"
                                    :repo="standing.repo"
                                    :busy="busy"
                                    @fix="fixRun"
                                    @dispatch="dispatchRun"
                                    @forget="forgetWorkflow(incident.view.failure, $event)"
                                >
                                    <PipelineRunRow
                                        v-for="run in incident.covered"
                                        :key="actionKey(run)"
                                        v-bind="rowProps(run, true)"
                                        @rerun="act($event, rerun)"
                                        @cancel="act($event, cancel)"
                                        @fix="fixRun"
                                    />
                                </MainFailureBanner>
                            </template>

                            <!-- Everyone sees warnings; only maintainers see the signing recipe. -->
                            <RowNote v-if="standing.repo.hookWarning" icon="exclamation-circle" tone="warning" class="break-words">
                                {{ standing.repo.hookWarning }}
                                <template v-if="standing.repo.hookRecipe"> {{ standing.repo.hookRecipe }}</template>
                            </RowNote>

                            <PipelineRunRow
                                v-for="run in boardOf(standing).rest"
                                :key="actionKey(run)"
                                v-bind="rowProps(run)"
                                @rerun="act($event, rerun)"
                                @cancel="act($event, cancel)"
                                @fix="fixRun"
                            />

                            <RowNote v-if="standing.runs.length === 0" variant="empty" :label="t(`pipelinesView.noRunsYetRepo`)" />
                        </RowGroup>

                        <!-- Hidden by the open project (the chip above says how many) is not the same as nothing connected. -->
                        <p v-if="repos.length === 0" class="py-8 text-center text-sm text-muted">
                            {{ projectHidden > 0 ? t(`pipelinesView.noneInProject`) : t(`pipelinesView.noWorkspaceRepoMaps`) }}
                        </p>

                        <!-- Every connected repo is silent; distinct from 'nothing is connected' and must not read like it. -->
                        <p v-else-if="sections.length === 0" class="py-8 text-center text-sm text-muted">
                            {{
                                t(`pipelinesView.noRunsYet`, {
                                    where:
                                        repos.length === 1 ? t(`pipelinesView.thisRepo`) : t(`pipelinesView.connectedRepos`, { count: repos.length }),
                                })
                            }}
                        </p>
                    </div>
                </Await>

                <!-- The self-hosted runners these runs land on, under the runs: outside the board's Await, since it reads
                     the computers rather than the CI routes, and draws nothing where no computer has runners. -->
                <RunnersSection :repos="repos" class="mt-8" />
            </div>
        </template>
    </SplitView>
</template>
