<script setup lang="ts">
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { ciFixBase, fixAttemptOf } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { isPipelineInFlight, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { isTagRef } from "./ciStreaks";
import {
    AgentRunButton,
    type AgentRunAttempt,
    type AgentRunBooking,
    Await,
    type AgentRunChoice,
    appLink,
    Avatar,
    Button,
    DiffStat,
    DisclosureRow,
    fixStanceLook,
    formatTimestamp,
    Icon,
    Modal,
    Section,
    StatusBadge,
    timeAgo,
    toneTint,
    useAgentRunPick,
    useDevice,
    useRemembered,
} from "@intentic/extension-ui";
import { type ComponentPublicInstance, computed, ref } from "vue";
import type { CiFix } from "./fixes/ciFixes";
import { compactAge, notCodeTipOf, stanceNoteOf, stanceSaid, stanceTone, type Tip } from "./fixes/fixChip";
import { useRunVerdict } from "./fixes/useRunVerdict";
import NotCodeNote from "./fixes/NotCodeNote.vue";
import { host } from "./host";
import PipelineDagGraph from "./graph/PipelineDagGraph.vue";
import PipelineGraph from "./graph/PipelineGraph.vue";
import PipelineJobs from "./graph/PipelineJobs.vue";
import { pipelineStages } from "./graph/pipelineDag";
import { runDuration, STATUS_TONE, triggerLabel } from "./statusVisual";
import { useRunJobs } from "./useRunJobs";
import { t } from "./i18n.js";

// One pipeline run row: fetches its own jobs on mount so the stage circles are readable without a click, and expands
// into the full job DAG. Stages are derived once here and handed to both renderers; the parent owns the action
// callbacks.
// A phone's row says what a glance there asks: did it pass, on which branch, when, and which job broke. The whole of it
// opens (the way to the forge is inside, so a tap on the subject never leaves the app), and inside are the jobs as a list.

const props = defineProps<{
    run: PipelineRun;
    busy: string | undefined;
    // Job name to consecutive failing runs; lifted to the view, a fact no single row can see.
    recurring: ReadonlyMap<string, number>;
    // Whether this is the branch's open failure, and which run closed it, if any; sets how loud the row is.
    open: boolean;
    superseded: PipelineRun | undefined;
    // Default-open when still running on the branch's newest commit, or a failure it left open (`arrivesOpen`).
    autoOpen: boolean;
    // This row's own agent, if any (ciFixes.ts): its conversation id derives from this run. Turns the button into a
    // report instead of an offer to start.
    fix: AgentSummary | undefined;
    // Another run's agent working the same branch, for a row with none of its own; only set when `fix` isn't, so a failed
    // row can't offer a second agent for work already in flight.
    branchFix: CiFix | undefined;
    // A failing-main banner above speaks for this row's branch (mainFailures.ts, leadsRows): the fix is the banner's, so
    // this row offers none of its own and shows only the run, Re-run and Cancel. One fix control per breakage.
    ledByBanner?: boolean;
    // The step outside the repository this row's agent ended on (ciFixes.ts, ownerStepOf): no commit fixes the failure,
    // so the row says the step and hands its weight to Re-run, which measures it once the step is taken.
    ownerStep?: string | undefined;
    // This row's agent pushed its fix itself (ciFixes.ts, pushOf): the run that push starts measures it.
    pushed?: boolean;
}>();
const emit = defineEmits<{
    rerun: [run: PipelineRun];
    cancel: [run: PipelineRun];
    // `resume` is the verb the caret's panel was ended with over an attempt that already exists; absent is the plain press.
    // `booking` is the button's own (useAgentRunPick): its model's allowance is spent, so the fix waits for the reopen.
    // `force` is Fix anyway: pressed over the verdict that nothing in the code failed (useRunVerdict).
    fix: [run: PipelineRun, pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined, force: boolean];
}>();

// vue-query caches per queryKey; each row owns its own entry, so remounts are free.
const runRef = computed(() => props.run);
const { jobs, loaded: jobsLoaded } = useRunJobs(runRef);
const stages = computed(() => pipelineStages(jobs.value));
// The stage circles and the job graph are remembered per pipeline (repo and workflow): that, not the run, decides
// how many stages and jobs a run draws.
const stagesSkeleton = computed(() => `pipelines.stages:${props.run.repo}:${props.run.workflow ?? ``}`);
const jobsSkeleton = computed(() => `pipelines.jobs:${props.run.repo}:${props.run.workflow ?? ``}`);

const { mobile } = useDevice();
const fullscreen = ref(false);

// Run's identity for the parent's in-flight action tracking; the row is keyed to one run.
const actionKey = `${props.run.host}:${props.run.project}:${props.run.runId}`;

// Seeded once from `autoOpen`, not bound: the row is keyed by its run (PipelinesView's `actionKey`), so later polls
// re-render it without resetting this. A row stays as its reader left it, closed or open, and a run finishing mid-view keeps
// its graph open. On a phone nothing arrives open by itself: one run's jobs are a screen, and the row has already named the
// one that failed.
const expanded = useRemembered(`pipelines.run.${actionKey}`, props.autoOpen && !mobile.value, `place`);

const tone = computed(() => STATUS_TONE[props.run.status]);
// Queued or going: the two states with something left to stop, so Cancel shows instead of Re-run.
const inFlight = computed(() => isPipelineInFlight(props.run.status));
const duration = computed(() => runDuration(props.run.durationSeconds));
// Commit subject, or else the run's own id: repeating the branch/sha below would be redundant.
const headline = computed(() => props.run.title ?? `#${props.run.runId}`);
const trigger = computed(() => triggerLabel(props.run.trigger));
// The jobs that broke, for a phone's row; under a failing-main banner the banner names them.
const broken = computed(() =>
    props.run.status !== `failed` || props.ledByBanner === true
        ? []
        : jobs.value.length === 0
          ? (props.run.failedJobs ?? [])
          : jobs.value.filter((job) => job.status === `failed`).map((job) => job.name),
);
// A phone's one line of facts. The lead glyph already says passed, failed and running; the quieter endings are said too.
const facts = computed(() =>
    [
        props.run.branch,
        duration.value,
        timeAgo(props.run.createdAt),
        [`success`, `failed`, `running`].includes(props.run.status) ? undefined : tone.value.label,
        props.superseded === undefined ? undefined : t(`pipelineRunRow.passedAgain`),
        trigger.value,
    ]
        .filter((fact) => fact !== undefined)
        .join(` · `),
);
// Running a passed run again is no phone row's business: that press is inside.
const rerunInside = computed(() => mobile.value && props.run.status === `success`);
// Per-row model choice for this failure's fix, seeded via the host so button and daemon agree on cost. Cleared once
// started, so the next fix reopens on the standing list. The attempt already on this failure rides into the picker
// (read at open, off the fleet as it stands then), so its bar ends in Continue / Start over.
const fixModel = useAgentRunPick(
    () => host().models,
    `pipeline-fix`,
    () => attemptOnOffer.value,
);

const api = host();
const agentLink = (id: string): { href: string; onClick: (event: MouseEvent) => void } =>
    // The agent's own page as the href, so ⌘-click opens a full tab like every other row on this board.
    // The plain click opens the conversation in the docked chat panel rather than navigating away.
    appLink(api.href(api.links.agent(id)), () => api.chat.openAgent(id));

// This row's own agent's fate, read once: drives the chip that replaces the button and its label when there's nothing
// left to report.
const fixState = computed(() => {
    const agent = props.fix;
    if (agent === undefined) {
        return undefined;
    }
    const stance = stanceSaid(agent, props.pushed);
    return { ...stance, ...fixStanceLook(stance.kind), link: agentLink(agent.id) };
});
// How a needs-you chip looks, worn by the step outside the repository too: the same ask of the reader.
const needsYouLook = fixStanceLook(`needs-you`);
// Branch's agent for a row with none of its own, in the same slot; its stance distinguishes a running turn from one
// parked on a question.
const branchState = computed(() => {
    const other = props.branchFix;
    if (other === undefined) {
        return undefined;
    }
    const stance = fixStance(other.agent);
    return { run: other.run, stance: { ...stance, ...fixStanceLook(stance.kind) }, link: agentLink(other.agent.id) };
});
// The agent's word that no commit fixes this: the step is the reader's, outside the repository.
const outside = computed(() => props.fix !== undefined && props.ownerStep !== undefined);
// Re-run carries the row's weight only once the agent's step outside the repository is what is left: re-running this
// same commit then measures it. A landed code fix is uncommitted in the workspace, so re-running this commit cannot
// measure it; the next push does, which its chip says (2026-11-12: the row said "Re-run to prove it" over every landed
// fix, a re-run that could only fail the same way). Never under a failing-main block, which says the move itself.
const proven = computed(() => props.ledByBanner !== true && outside.value);

// Which attempt at this run the row's agent is (conversation-ids.ts): 1 wears the bare id, later ones their number.
const attemptNumber = computed(() =>
    props.fix === undefined ? undefined : fixAttemptOf(ciFixBase(props.run.repo, props.run.runId, [props.fix.id]), props.fix.id),
);
// Only worth a word past the first: "attempt 1" on every chip would be noise, "attempt 3" is the story.
const attemptWord = computed(() =>
    attemptNumber.value === undefined || attemptNumber.value <= 1 ? undefined : t(`pipelineRunRow.attemptWord`, { n: attemptNumber.value }),
);
/* An attempt is continuable only when it has ended; landed attempts are history. */
const attemptOnOffer = computed<AgentRunAttempt | undefined>(() => {
    const state = fixState.value;
    if (state === undefined || state.kind === `landed`) {
        return undefined;
    }
    const files = props.fix?.diff?.files ?? 0;
    const summary = [
        t(`pipelineRunRow.attemptSummary`, { n: attemptNumber.value ?? 1 }),
        props.fix?.model,
        state.label.toLowerCase(),
        files === 0 ? undefined : t(`pipelineRunRow.filesOnBranch`, { count: files }, files),
    ]
        .filter((part) => part !== undefined)
        .join(` · `);
    return { summary, continuable: state.retry };
});

// Why the button is quiet: superseded (failure is over), behind a newer open failure (not the run to fix), or a branch
// agent already exists. The caret, not this card, says what a fix will spend.
const demoted = computed((): Tip | undefined => {
    const branch = { label: t(`tip.branch`), value: props.run.branch };
    if (props.branchFix !== undefined) {
        return {
            title: t(`pipelineRunRow.fixUnderway`),
            tone: `info`,
            rows: [branch, { label: t(`tip.fromRun`), value: `#${props.branchFix.run.runId}` }],
            note: t(`pipelineRunRow.openThatOneFirst`),
        };
    }
    if (props.open) {
        return undefined;
    }
    return props.superseded !== undefined
        ? { title: t(`pipelineRunRow.passedSince`), tone: `success`, rows: [branch], note: t(`pipelineRunRow.failureIsHistory`) }
        : { title: t(`pipelineRunRow.newerFailure`), rows: [branch], note: t(`pipelineRunRow.fixThatRun`) };
});
// Loud only on the branch's open failure, while no agent is already on it.
const loud = computed(() => props.open && props.branchFix === undefined);
// Whether this row draws any of the fix controls: none under a failing-main banner, which holds them for the branch.
const ownsFix = computed(() => props.ledByBanner !== true);

// Whether nothing in the code failed (useRunVerdict), asked only of a failed row that would offer a fresh agent: one with an
// attempt of its own, or a branch agent beside it, is past that question. Unknown reads as the code's, so the row offers
// Fix as before until the verdict lands and the press says any refusal itself.
const asksVerdict = computed(() => props.run.status === `failed` && ownsFix.value && props.fix === undefined && props.branchFix === undefined);
const verdict = useRunVerdict(runRef, asksVerdict);
const notCode = computed((): readonly string[] | undefined => {
    const reasons = verdict.notCode.value;
    return asksVerdict.value && reasons !== undefined && reasons.length > 0 ? reasons : undefined;
});
// The verdict as a card, on the chip and on both buttons it changes.
const notCodeTip = computed((): Tip | undefined => (notCode.value === undefined ? undefined : notCodeTipOf(notCode.value)));

// Precision matches the amount: a sub-cent turn still shows something.
const spend = computed<string | undefined>(() => {
    const usd = props.fix?.costUsd;
    return usd === undefined || usd === 0 ? undefined : usd >= 0.1 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(3)}`;
});
// Diff size, not just a file count, answers the question 'Fix ready' actually raises.
const fixDiff = computed(() => {
    const diff = props.fix?.diff;
    return diff === undefined || diff.files === 0 ? undefined : diff;
});

const fixAge = computed<string | undefined>(() => {
    const agent = props.fix;
    return agent === undefined ? undefined : compactAge(agent.startedAt ?? agent.updatedAt);
});
// A live turn is timed from its start; a settled one from when it last did anything.
const fixSince = computed<string | undefined>(() => {
    const agent = props.fix;
    if (agent === undefined) {
        return undefined;
    }
    return agent.startedAt === undefined ? timeAgo(agent.updatedAt) : t(`pipelineRunRow.startedAgo`, { ago: timeAgo(agent.startedAt) });
});
// Spells out what the chip abbreviates, for the tooltip and screen reader. Model name and file count live only here;
// the chip's numbers say the same in fewer pixels.
const fixFacts = computed<string | undefined>(() => {
    const agent = props.fix;
    const state = fixState.value;
    if (agent === undefined || state?.kind === `landed`) {
        return undefined;
    }
    const files = agent.diff?.files ?? 0;
    return (
        [attemptWord.value, fixSince.value, agent.model, spend.value, files === 0 ? undefined : t(`pipelineRunRow.files`, { count: files }, files)]
            .filter((part) => part !== undefined)
            .join(` · `) || undefined
    );
});
// Age, spend and diff show while a fix is in play; once landed, the label is the whole report.
const showFixChipMeta = computed(() => fixState.value !== undefined && fixState.value.kind !== `landed`);
// The chip spelled out as a card: its state, the facts behind its numbers, and the one next move. fixStance's own `hint`
// is a sentence, so the card says its move in a few words instead.
const fixDetail = computed((): Tip | undefined => {
    const state = fixState.value;
    const agent = props.fix;
    if (state === undefined || agent === undefined) {
        return undefined;
    }
    const counted = state.kind !== `landed`;
    const files = agent.diff?.files ?? 0;
    return {
        title: state.label,
        tone: stanceTone(state.kind),
        rows: counted
            ? [
                  // Only past the first, as on the chip: "attempt 3" is the story, "attempt 1" noise.
                  { label: t(`tip.attempt`), value: attemptNumber.value !== undefined && attemptNumber.value > 1 ? attemptNumber.value : `` },
                  agent.startedAt === undefined
                      ? { label: t(`tip.updated`), value: timeAgo(agent.updatedAt) }
                      : { label: t(`tip.started`), value: timeAgo(agent.startedAt) },
                  { label: t(`tip.model`), value: agent.model ?? `` },
                  { label: t(`tip.cost`), value: spend.value ?? `` },
                  { label: t(`tip.files`), value: files === 0 ? `` : files },
                  // The provider's own failure line, when there is one: often the only record of an unwatched run.
                  { label: t(`tip.error`), value: agent.failure ?? ``, tone: `danger` },
              ]
            : [],
        note: stanceNoteOf(state.kind, { pushed: props.pushed, release: isTagRef(props.run.branch) }),
    };
});
// The step outside the repository as the chip's card: what to do, then the press that measures it.
const outsideDetail = computed((): Tip | undefined =>
    props.ownerStep === undefined
        ? undefined
        : { title: t(`pipelineRunRow.ownerStepTitle`), tone: `warning`, rows: [{ label: t(`tip.step`), value: props.ownerStep }], note: t(`pipelineRunRow.ownerStepNote`) },
);
// The chip in words: an `aria-label` replaces what's read, so a screen reader never gets the abbreviations directly.
const fixAria = computed<string | undefined>(() => {
    const state = fixState.value;
    if (state === undefined) {
        return undefined;
    }
    return fixFacts.value === undefined
        ? t(`pipelineRunRow.fixAria`, { state: state.label.toLowerCase() })
        : t(`pipelineRunRow.fixAriaFacts`, { state: state.label.toLowerCase(), facts: fixFacts.value });
});

// One card: what happened leads; why the button is quiet follows as one more row, its headline against the branch.
const startHint = computed((): Tip | undefined => {
    const fix = fixState.value?.retry === true ? fixDetail.value : undefined;
    const why = demoted.value;
    if (fix === undefined || why === undefined) {
        return fix ?? why;
    }
    return {
        ...fix,
        rows: [...(fix.rows ?? []), { label: why.title, value: props.run.branch, tone: why.tone }],
    };
});

// The press opens the agents board at once, where a card stands in for the agent while the sandbox reads the logs
// (PipelinesView `fixRun`), so the button never has to name that wait itself.
// Over a verdict that the code did not fail, the press overrules it, and says so.
const fixLabel = computed(() => {
    if (fixState.value?.retry === true) {
        return t(`pipelineRunRow.continue`);
    }
    return notCode.value === undefined ? t(`pipelineRunRow.fixAgent`) : t(`pipelineRunRow.fixAnyway`);
});
// Re-run is the way forward from a failure the code did not cause, as it is once an agent's step outside the repository
// is taken (`proven`); never under a failing-main block, which holds the branch's controls.
const rerunLeads = computed(() => proven.value || (notCode.value !== undefined && loud.value));
const rerunTip = computed((): Tip | undefined => (proven.value ? { title: t(`pipelineRunRow.proveTheFix`), note: t(`pipelineRunRow.afterTheStep`) } : notCodeTip.value));

const startFix = (): void => {
    emit(`fix`, props.run, fixModel.overridden.value ? fixModel.model.value : undefined, fixModel.resume.value, fixModel.booking.value, notCode.value !== undefined);
    fixModel.clear();
};

// "Start over" beside a chip for an attempt still in play opens the picker rather than acting: the panel names the
// attempt, and its own button is the press that stops and files it away. No one-click path retires a working agent.
const startOver = ref<ComponentPublicInstance>();
const openStartOver = (): void => {
    const el = startOver.value?.$el as HTMLElement | undefined;
    if (el === undefined) {
        return;
    }
    void fixModel.choose(el, t(`pipelineRunRow.startOver`)).then((committed) => {
        if (committed) {
            startFix();
        }
    });
};
</script>

<template>
    <!-- The vendor headline stays a link; the disclosure controls job details. -->
    <!-- @container: the chip's content is measured against this row, not the window, which the chat panel can halve. -->
    <!-- No status stripe down the left edge: the lead glyph and the status tag in the row's line already carry the status. -->
    <DisclosureRow
        class="@container"
        :hit="mobile ? `header` : `pair`"
        body="drawer"
        wide-control
        controls="under"
        :title="mobile ? headline : undefined"
        :description="mobile ? facts : undefined"
        v-model:open="expanded"
    >
        <template #lead="{ iconClass, mark }">
            <!-- `data-lane-node`: inside a failing-main block, the lane drawn from its header ends on this glyph. -->
            <Icon data-lane-node :name="tone.icon" :spin="tone.spin" class="shrink-0" :class="[iconClass, tone.text]" :aria-label="tone.label" />
            <Avatar v-if="!mobile" :size="mark" :name="run.authorName" :src="run.authorAvatarUrl" />
        </template>

        <template v-if="!mobile" #title>
            <div class="flex min-w-0 items-center gap-2">
                <a
                    :href="run.url"
                    target="_blank"
                    rel="noopener"
                    class="touch-target min-w-0 truncate text-sm font-medium text-content hover:text-link"
                    v-tooltip.top.overflow="headline"
                >
                    {{ headline }}
                </a>
                <!-- The later successful run link verifies the failed job's recovery. -->
                <a
                    v-if="superseded"
                    :href="superseded.url"
                    target="_blank"
                    rel="noopener"
                    class="touch-target inline-flex shrink-0 items-center gap-1 rounded border border-line px-2.5 py-1 text-2xs font-medium text-subtle hover:text-link"
                    v-tooltip.top="{
                        title: t(`pipelineRunRow.passedAgain`),
                        tone: `success`,
                        rows: [
                            { label: t(`tip.branch`), value: run.branch },
                            { label: t(`tip.run`), value: `#${superseded.runId}` },
                        ],
                        note: t(`pipelineRunRow.checkJobRan`),
                    }"
                >
                    <Icon name="check-circle" class="text-2xs text-success" />
                    {{ t(`pipelineRunRow.supersededBy`) }}
                    <span class="font-mono">{{ superseded.sha.slice(0, 7) }}</span>
                </a>
            </div>
        </template>

        <template v-if="!mobile" #description>
            <!-- One line: the author and the branch give way first, the short sha, the duration and the tags keep their width. -->
            <span class="flex min-w-0 items-center gap-x-2 text-subtle">
                <span v-if="run.authorName" class="min-w-0 truncate font-medium text-muted">{{ run.authorName }}</span>
                <span class="inline-flex min-w-0 items-center gap-1">
                    <Icon name="code" class="shrink-0 text-2xs" />
                    <span class="min-w-0 truncate font-mono">{{ run.branch }}</span>
                </span>
                <span class="shrink-0 font-mono text-subtle/70">{{ run.sha.slice(0, 7) }}</span>
                <span v-if="duration" class="inline-flex shrink-0 items-center gap-1">
                    <Icon name="clock" class="text-2xs" />
                    {{ duration }}
                </span>
                <StatusBadge :variant="tone.variant" :label="tone.label" size="xs" class="shrink-0" />
                <!-- Nothing in the code failed (useRunVerdict): said beside the status, since it changes what the row offers. -->
                <StatusBadge
                    v-if="notCode"
                    v-tooltip.top="notCodeTip"
                    variant="warning"
                    :label="t(`pipelineRunRow.notCodeChip`)"
                    size="xs"
                    class="shrink-0"
                />
                <!-- Only unusual origins earn a tag; a plain push is every repo's default. -->
                <StatusBadge v-if="trigger" variant="neutral" :label="trigger" size="xs" class="shrink-0" />
            </span>
        </template>

        <template v-if="!rerunInside" #control>
            <StatusBadge v-if="mobile && notCode" variant="warning" :label="t(`pipelineRunRow.notCodeChip`)" size="xs" />
            <span v-if="mobile && broken.length > 0" class="min-w-0 basis-full break-words font-mono text-2xs text-danger">{{ broken.join(`, `) }}</span>
            <!-- Stages and actions both wrap, or two buttons that refuse to shrink squeeze the circles the row exists to show. -->
            <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" :class="mobile ? `` : `ml-auto justify-end`">
                <!-- `basis-0` with a ~3-circle floor: the graph is the one element here that can give ground, but not below legibility. -->
                <!-- Padding is `hover:scale-110`'s headroom: without it, a scaled circle overflows the box's exact-fit size and flashes both scrollbars. -->
                <div v-if="!mobile" class="flex max-w-max min-w-24 flex-1 basis-0 items-center overflow-x-auto p-1">
                    <!-- Jobs that could not be read leave the circles out, as a run with none would; the expanded row says why. -->
                    <Await v-if="jobsLoaded.state !== `failed`" :of="jobsLoaded" :imprint="stagesSkeleton">
                        <PipelineGraph v-if="stages.length > 0" :stages="stages" :recurring="recurring" />
                        <!-- Same circles-and-connectors geometry as the real graph, so the row doesn't re-flow once jobs land.
                             Laid straight into the box above, whose `flex items-center` lines them up. -->
                        <template #fallback>
                            <template v-for="i in 3" :key="i">
                                <span v-if="i > 1" class="h-px w-3 shrink-0 bg-line"></span>
                                <span class="skeleton h-6 w-6 shrink-0 rounded-full"></span>
                            </template>
                        </template>
                    </Await>
                </div>

                <!-- Time + actions -->
                <!-- On a phone two long labels (German's fix and re-run) are wider than the row: the second goes under the first. -->
                <div class="flex items-center gap-2" :class="mobile ? `min-w-0` : `shrink-0`">
                    <span v-if="!mobile" class="text-2xs text-subtle" v-tooltip.top="formatTimestamp(run.createdAt)">
                        {{ timeAgo(run.createdAt) }}
                    </span>
                    <div class="flex items-center gap-1" :class="mobile ? `flex-wrap` : ``">
                        <!-- Under a failing-main banner the banner is the fix's one home; the row keeps Re-run and Cancel. -->
                        <template v-if="ownsFix">
                            <!-- A branch agent is shown when the run has no agent of its own. -->
                            <a
                                v-if="branchState"
                                v-bind="branchState.link"
                                class="touch-target inline-flex shrink-0 items-center gap-1 rounded border border-line px-2 py-1 text-xs font-medium text-subtle hover:bg-overlay hover:text-content"
                                v-tooltip.top="demoted"
                                :aria-label="t(`pipelineRunRow.agentAlreadyWorkingOn`, { branch: run.branch, runId: branchState.run.runId })"
                            >
                                <Icon :name="branchState.stance.icon" :spin="branchState.stance.spin" class="text-2xs" />
                                {{ t(`pipelineRunRow.agentOnBranch`) }}
                            </a>
                            <!-- The agent's step outside the repository outranks what it holds: no commit fixes this failure. -->
                            <a
                                v-if="outside && fixState !== undefined"
                                v-bind="fixState.link"
                                class="ui-chip shrink-0 font-medium"
                                :class="[needsYouLook.ink, needsYouLook.chip]"
                                v-tooltip.top="outsideDetail"
                                :aria-label="t(`pipelineRunRow.ownerStepAria`, { step: ownerStep ?? `` })"
                            >
                                <Icon :name="needsYouLook.icon" class="text-2xs" />
                                {{ t(`pipelineRunRow.ownerStepChip`) }}
                            </a>
                            <!-- One slot for the agent, whichever half of its life applies (fixStance.ts owns the words). -->
                            <a
                                v-else-if="fixState !== undefined && !fixState.retry"
                                v-bind="fixState.link"
                                class="ui-chip shrink-0 font-medium"
                                :class="[fixState.ink, fixState.chip]"
                                v-tooltip.top="fixDetail"
                                :aria-label="fixAria"
                            >
                                <Icon :name="fixState.icon" :spin="fixState.spin" class="text-2xs" />
                                {{ fixState.label }}
                                <span v-if="showFixChipMeta && fixAge" class="text-2xs font-normal tabular-nums text-subtle">{{ fixAge }}</span>
                                <span v-if="showFixChipMeta && spend" class="hidden text-2xs font-normal tabular-nums text-subtle @3xl:inline">{{
                                    spend
                                }}</span>
                                <DiffStat
                                    v-if="showFixChipMeta && fixDiff"
                                    class="hidden @3xl:inline"
                                    :additions="fixDiff.insertions"
                                    :deletions="fixDiff.deletions"
                                />
                            </a>
                            <!-- Active attempts expose the remaining detail action beside their chip. -->
                            <Button
                                v-if="!outside && fixState !== undefined && fixState.ongoing && run.status === `failed`"
                                ref="startOver"
                                :label="t(`pipelineRunRow.startOver`)"
                                size="small"
                                tier="quiet"
                                icon-pos="right"
                                :loading="busy === actionKey"
                                :disabled="busy !== undefined"
                                v-tooltip.top="{ title: t(`pipelineRunRow.freshAttempt`), note: t(`pipelineRunRow.opensPickerFirst`) }"
                                @click="openStartOver"
                            >
                                <template #icon><Icon name="chevron-down" class="text-2xs" /></template>
                            </Button>
                            <!-- Only an unassigned branch failure gets the primary action: not beside a landed fix, which the
                                 next push measures, nor beside a step outside the repository, which no agent can take. -->
                            <!-- Over a verdict that nothing in the code failed it stays, quiet, as Fix anyway: the reader may
                                 know better, and the press then forces the agent the backend would refuse. -->
                            <AgentRunButton
                                v-else-if="run.status === `failed` && !outside && fixState?.kind !== `landed`"
                                :label="fixLabel"
                                :picker="fixModel"
                                :tier="loud && !notCode ? `accent` : `quiet`"
                                :loading="busy === actionKey"
                                :disabled="busy !== undefined"
                                :hint="notCodeTip ?? startHint"
                                @run="startFix"
                            />
                        </template>
                        <!-- Queued runs also expose cancellation while waiting for a runner. -->
                        <Button
                            v-if="inFlight"
                            :label="t(`pipelineRunRow.cancel`)"
                            size="small"
                            :tier="mobile ? `boring` : `quiet`"
                            :loading="busy === actionKey"
                            :disabled="busy !== undefined"
                            @click="emit(`cancel`, run)"
                        />
                        <!-- Last rung: fix, review, land, prove it. -->
                        <Button
                            v-else
                            :label="t(`pipelineRunRow.reRun`)"
                            size="small"
                            :tier="rerunLeads ? `accent` : mobile ? `boring` : `quiet`"
                            :loading="busy === actionKey"
                            :disabled="busy !== undefined"
                            v-tooltip.top="rerunTip"
                            @click="emit(`rerun`, run)"
                        />
                    </div>
                </div>
            </div>
        </template>

        <!-- Expanded shows only the job graph: the agent facts it once repeated here now live entirely on the header chip. -->
        <template #below>
            <!-- What is true now, in full where the row opens: an open failure arrives open, so this is read before any press. -->
            <NotCodeNote v-if="notCode" :reasons="notCode" class="mb-3" />
            <Await :of="jobsLoaded" :imprint="jobsSkeleton" :label="t(`pipelineRunRow.loadingJobs`)">
                <template #fallback>
                    <div
                        class="flex h-36 items-center gap-3 overflow-hidden rounded-lg border border-line bg-canvas px-4"
                        role="status"
                        aria-busy="true"
                        :aria-label="t(`pipelineRunRow.loadingJobs`)"
                    >
                        <template v-for="i in 3" :key="i">
                            <span v-if="i > 1" class="h-px w-6 shrink-0 bg-line"></span>
                            <span class="skeleton h-12 w-48 shrink-0 rounded-md"></span>
                        </template>
                    </div>
                </template>
                <PipelineJobs v-if="mobile && stages.length > 0" :stages="stages" :recurring="recurring" />
                <PipelineDagGraph
                    v-else-if="stages.length > 0"
                    :stages="stages"
                    :recurring="recurring"
                    @expand="fullscreen = true"
                />

                <Section v-else-if="run.failedJobs?.length" :label="t(`pipelineRunRow.failedJobs`)" density="dense">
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

                <p v-else class="py-2 text-xs text-muted">{{ t(`pipelineRunRow.noJobDetailsAvailable`) }}</p>
            </Await>

            <div v-if="mobile" class="mt-3 flex flex-wrap gap-2">
                <Button :href="run.url" as="a" target="_blank" rel="noopener" size="small" tier="boring" :label="t(`runSide.openOn`, { forge: run.host === `gitlab` ? `GitLab` : `GitHub` })">
                    <template #icon><Icon name="external-link" /></template>
                </Button>
                <Button
                    v-if="rerunInside"
                    :label="t(`pipelineRunRow.reRun`)"
                    size="small"
                    tier="boring"
                    :loading="busy === actionKey"
                    :disabled="busy !== undefined"
                    @click="emit(`rerun`, run)"
                />
            </div>

            <!-- Same graph, given the window: worth reading whole exactly when panning inside the row would be needed. -->
            <Modal v-model:open="fullscreen" size="full" :scroll="false" :header="t(`pipelineRunRow.jobGraph`, { headline })">
                <PipelineDagGraph :stages="stages" :recurring="recurring" fill />
            </Modal>
        </template>
    </DisclosureRow>
</template>
