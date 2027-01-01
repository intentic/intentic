<script setup lang="ts">
import type { SideViewInput } from "@intentic/extension-api";
import { Icon, Section, SideBarTools, toneTint, ui, useNarrow } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import GraphTools from "./graph/GraphTools.vue";
import PipelineDagGraph from "./graph/PipelineDagGraph.vue";
import RunMove from "./RunMove.vue";
import { owedOn } from "./attention/inboxSource";
import { pipelineStages } from "./graph/pipelineDag";
import { forgeRunUrl, runRefOf } from "./runSide";
import { useFailureHistory } from "./useFailureHistory";
import { useRun } from "./useRun";
import { useRunJobs } from "./useRunJobs";
import { t } from "./i18n.js";

// One CI run beside whatever the reader is doing (a chat about the failure, the fix agent's own conversation): its job
// graph, or what failed. Its tab is its heading (runSide.ts, describeRun): how it went, what it is called, and on hover its
// branch, commit and times; its tools ride the panel's bar beside that tab. Over the graph stands only what the run owes the
// reader, with the presses for it (RunMove.vue, 2027-01-01): it opens in the Inbox's place from a row there, and was a dead
// end that named a failed job and offered nothing. The rest, every run and cancelling one, stays on Pipelines, which the
// side panel's "Open in Pipelines" moves to.

const { input } = defineProps<{ input: SideViewInput }>();

const runRef = computed(() => runRefOf(input));
const { run, runs, repos, reading } = useRun(runRef);
const repo = computed(() => repos.value.find((entry) => entry.repo === runRef.value?.repo));
const page = computed(() => (runRef.value === undefined ? undefined : forgeRunUrl(runRef.value.runId, run.value, repo.value)));

const owed = computed(() => (runRef.value === undefined ? undefined : owedOn(runRef.value)));

// The same job list and read the board's row makes, so the two never disagree and share one cache entry.
const { jobs, isLoading: jobsLoading } = useRunJobs(run);
const stages = computed(() => pipelineStages(jobs.value));

// Which of its jobs keep failing on this branch, as the board marks them; only this branch's runs are read for it.
const branchRuns = computed(() => runs.value.filter((other) => other.repo === run.value?.repo && other.branch === run.value.branch));
const { recurring } = useFailureHistory(branchRuns);
const recurringJobs = computed(() => new Map(recurring.value.filter((item) => item.repo === run.value?.repo && item.branch === run.value.branch).map((item) => [item.job, item.runs])));

// A side panel is a column: the stages run down it rather than across, whatever the board's layout switch says, until it
// is dragged wide enough for columns; from there the switch is drawn and the reader's layout holds.
const graphBox = ref<HTMLElement>();
const narrow = useNarrow(graphBox, 36);
const graph = ref<{ fitAll: () => void }>();

const forge = computed(() => run.value?.host ?? repo.value?.host ?? `github`);
const forgeName = computed(() => (forge.value === `gitlab` ? `GitLab` : `GitHub`));
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col bg-canvas">
        <SideBarTools v-if="run !== undefined">
            <GraphTools v-if="graph" :held="narrow" @fit="graph.fitAll()" />
            <!-- The forge's own mark: the panel's arrow beside it leads to Pipelines. -->
            <a
                v-if="page !== undefined"
                :href="page"
                target="_blank"
                rel="noopener"
                :class="ui.iconButton({ size: `md` }, `shrink-0`)"
                :aria-label="t(`runSide.openOn`, { forge: forgeName })"
                v-tooltip.bottom="forgeName"
            >
                <Icon :name="forge" class="text-sm" />
            </a>
        </SideBarTools>

        <RunMove v-if="owed !== undefined" :key="`${owed.main}:${owed.repo}:${owed.branch}`" :breakage="owed" />

        <div ref="graphBox" class="relative flex min-h-0 flex-1 flex-col">
            <div v-if="runRef === undefined" class="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted">
                {{ t(`runSide.unreadable`) }}
            </div>
            <div v-else-if="reading || jobsLoading" class="flex flex-1 items-center justify-center" role="status" aria-busy="true" :aria-label="t(`pipelineRunRow.loadingJobs`)">
                <Icon name="spinner" spin class="text-xl text-subtle" aria-hidden="true" />
            </div>
            <!-- Its forge would not say, or this sandbox cannot ask it: the run's page there is still a press away. -->
            <div v-else-if="run === undefined" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <Icon name="pipelines" class="text-2xl text-subtle" />
                <p class="text-xs text-muted">{{ t(`runSide.notRead`, { number: runRef.runId, repo: runRef.repo }) }}</p>
                <a v-if="page !== undefined" :href="page" target="_blank" rel="noopener" :class="ui.textButton()">
                    {{ t(`runSide.openOn`, { forge: forgeName }) }}
                </a>
            </div>
            <!-- The whole graph, given the tab: pan and zoom inside it rather than a band cropped to a row. -->
            <PipelineDagGraph
                v-else-if="stages.length > 0"
                ref="graph"
                :stages="stages"
                :recurring="recurringJobs"
                fill
                bare
                :direction="narrow ? `TB` : undefined"
            />
            <Section v-else-if="run.failedJobs?.length" class="px-5 py-4" :label="t(`pipelineRunRow.failedJobs`)">
                <div class="flex flex-wrap gap-1.5">
                    <span
                        v-for="job in run.failedJobs"
                        :key="job"
                        :class="
                            toneTint(`danger`, `soft`, `inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-danger`)
                        "
                    >
                        <Icon name="exclamation-circle" class="text-2xs" />
                        {{ job }}
                    </span>
                </div>
            </Section>
            <p v-else class="px-5 py-4 text-xs text-muted">{{ t(`pipelineRunRow.noJobDetailsAvailable`) }}</p>
        </div>
    </div>
</template>
