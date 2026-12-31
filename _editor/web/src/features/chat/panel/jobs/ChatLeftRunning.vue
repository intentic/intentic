<!-- What a chat whose turn is over still has going, one line of the dock: the first of them, or the one at a prompt, and the rest behind its count. -->
<script setup lang="ts">
import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { Button, formatElapsed, type IconName } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import { useAgents } from "../../../../models/fleet/useAgents";
import { stoppedOrSay } from "./stopOutcome";
import { portTargetId } from "../../../../models/preview/previewModel";
import { previewRunnerPort } from "../../../../models/preview/runnerPreviews";
import { openPreviewBeside } from "../../../../workbench/browsers/browsersSurface";
import { useOperations } from "../../../../workbench/operations/operations";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { portsLine, runningJobs } from "../../transcript/jobPhase";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ChatDockList from "../../dock/ChatDockList.vue";
import { type LeftRunningRow, portOf, previewable } from "./leftRunningRow";
import LeftRunningPresses from "./LeftRunningPresses.vue";

// What a chat whose turn is over still has going, at the foot of the transcript where a reader looks to see whether it
// is done: the jobs the turn left (the ones it waits on, which wake it when they exit, and the servers it left running
// for the person) and the watches it armed. The transcript rows that started them scroll away; the status bar's count
// says how many, not that the chat is not finished. Absent while a turn streams, whose own status line speaks for it.

const t = useT();

const { conversation, streaming } = usePaneView();
const { agentById, stopJob, stopWatching } = useAgents();
const { reachable } = useSandbox();
const router = useRouter();

const agent = computed(() => agentById(conversation.value.conversationId));
const jobs = computed(() => runningJobs(agent.value?.jobs));
// A job's own watch is said on the job's row; only the watches the agent armed itself get rows of their own.
const jobWatches = computed(() => new Set(jobs.value.flatMap((job) => (job.watch === undefined ? [] : [job.watch]))));
const watches = computed(() => (agent.value?.watches ?? []).filter((watch) => !jobWatches.value.has(watch.id)));

const visible = computed(() => !streaming.value && (jobs.value.length > 0 || watches.value.length > 0));
const now = useNow(() => visible.value);

// A job sitting at a prompt (AgentJob.inputWait): its exit, the one thing its wake waits on, will not come by itself.
const asking = (job: AgentJob): boolean => job.inputWait !== undefined && job.stoppedBy === undefined;
const atPrompt = computed(() => jobs.value.some(asking));

// Whether anything here runs the chat again by itself, which is what "is it done?" is really asking.
const wakes = computed(() => watches.value.length > 0 || jobs.value.some((job) => job.handed !== true && !asking(job)));

const watchOf = (job: AgentJob): AgentWatch | undefined => agent.value?.watches?.find((watch) => watch.id === job.watch);

const jobDetail = (job: AgentJob): string => {
    const elapsed = formatElapsed((now.value - job.startedAt) / 1000);
    if (job.stoppedBy !== undefined) {
        return t(`chat.chatLeftRunning.stopping`);
    }
    if (job.inputWait !== undefined) {
        return t(`chat.chatLeftRunning.atPrompt`, { elapsed: formatElapsed((now.value - job.inputWait.since) / 1000), program: job.inputWait.program });
    }
    if (job.handed === true) {
        // Handed over before the sandbox saw it listen (it was still starting, or it detached from its pane), so there is
        // no port to name yet; the daemon names one once it sees it (job-fates.ts reattributeHandedPorts).
        return portOf(job) === undefined
            ? t(`chat.chatLeftRunning.servedNowhere`, { elapsed })
            : t(`chat.chatLeftRunning.servedOn`, { ports: portsLine(job.ports ?? []), elapsed });
    }
    const watch = watchOf(job);
    return watch === undefined
        ? t(`chat.chatLeftRunning.running`, { elapsed })
        : t(`chat.chatLeftRunning.wakesOnExit`, { elapsed, left: formatElapsed((watch.deadlineAt - now.value) / 1000) });
};

// A time the agent set itself checks nothing, so it is only how long is left.
const watchDetail = (watch: AgentWatch): string => {
    const left = formatElapsed((watch.deadlineAt - now.value) / 1000);
    return watch.once === true
        ? t(`chat.chatLeftRunning.timeLine`, { left })
        : t(`chat.chatLeftRunning.watchLine`, { interval: formatElapsed(watch.intervalSeconds), left });
};

const rows = computed((): readonly LeftRunningRow[] => [
    ...jobs.value.map((job) => ({
        key: `job:${job.id}`,
        icon: (job.stoppedBy !== undefined ? `stop` : asking(job) ? `terminal` : job.handed === true ? `server` : `spinner`) as IconName,
        spin: job.stoppedBy === undefined && job.handed !== true && !asking(job),
        label: job.label,
        detail: jobDetail(job),
        warn: asking(job),
        job,
    })),
    ...watches.value.map((watch) => ({
        key: `watch:${watch.id}`,
        icon: (watch.once === true ? `clock` : `eye`) as IconName,
        spin: false,
        label: watch.note,
        detail: watchDetail(watch),
        warn: false,
        watch,
    })),
]);

// One of them on the line: the one at a prompt, which never ends by itself, else the first. All of them are a press away.
const current = computed(() => (visible.value ? (rows.value.find(({ warn }) => warn) ?? rows.value[0]) : undefined));
const prompting = computed(() => rows.value.filter(({ warn }) => warn).map(({ key }) => key));
const outlook = computed(() =>
    atPrompt.value ? t(`chat.chatLeftRunning.stuckAtPrompt`) : wakes.value ? t(`chat.chatLeftRunning.wakes`) : t(`chat.chatLeftRunning.leftForYou`),
);

// One press at a time per row, kept with the conversation rather than this card, which goes whenever a turn starts or
// the pane closes: a stop still out is still held when the card is drawn again, and a refusal (which leaves the thing
// running) is still said. Said under the card, since the row it came from may be gone by then; only the latest press
// speaks there, as a fresh press used to clear the last one's refusal. A watch's row in the transcript (NoticeWatchStop)
// files its stop under the same key, so the two surfaces hold one press between them.
const stops = useOperations(() => `chat/${conversation.value.conversationId}/stops`);
const pressing = (key: string): boolean => stops.at(key)?.state === `running`;
const refused = computed(() => {
    const last = stops.all.value.toSorted((a, b) => b.order - a.order)[0];
    return last?.state === `failed` && last.failure !== undefined ? (last.failure.detail ?? last.failure.title) : undefined;
});
const press = (row: LeftRunningRow, act: () => Promise<void>): void => {
    void stops.run(row.key, {
        what: t(`chat.chatLeftRunning.stoppingRow`, { label: row.label }),
        failed: t(`chat.chatLeftRunning.stopFailed`),
        done: () => t(`chat.chatLeftRunning.stoppedRow`, { label: row.label }),
        task: act,
    });
};

const nothingStopped = (reason: string): string => t(`chat.chatLeftRunning.nothingStopped`, { reason });
const stop = (row: LeftRunningRow): void => {
    const id = conversation.value.conversationId;
    if (row.job !== undefined) {
        const jobId = row.job.id;
        press(row, async () => stoppedOrSay(await stopJob(id, jobId), nothingStopped));
    } else if (row.watch !== undefined) {
        const watchId = row.watch.id;
        press(row, async () => stoppedOrSay(await stopWatching(id, watchId), nothingStopped));
    }
};

// A server left for the person opens where a person looks at one, beside the chat that started it, so what it serves
// and the conversation changing it are on one screen; Preview offers publishing it from there.
// A runner's server (the conversation runs on one) is the runner's port: forwarded through this sandbox first, and a
// refusal (a port the runner will not show, a runner offline) said where a refused stop is.
const preview = (job: AgentJob): void => {
    const port = portOf(job);
    const runner = agent.value?.runner;
    if (port === undefined) {
        return;
    }
    if (runner === undefined) {
        openPreviewBeside(router, portTargetId(port));
        return;
    }
    void stops.run(`preview:${job.id}`, {
        what: t(`chat.chatLeftRunning.openInPreview`),
        failed: t(`chat.chatLeftRunning.previewFailed`),
        task: async () => openPreviewBeside(router, (await previewRunnerPort(runner, port, job.label)).id),
    });
};
</script>

<template>
    <ChatDockLine
        v-if="current !== undefined"
        :seat="atPrompt ? `stuck` : `running`"
        :about="atPrompt ? prompting : conversation.conversationId"
        :icon="current.icon"
        :spin="current.spin"
        :tone="current.warn ? `warning` : current.spin ? `busy` : `quiet`"
        :kind="t(`chat.chatLeftRunning.title`)"
        :title="current.label"
        :count="rows.length"
        class="chat-left-running"
        role="status"
    >
        <template #detail>
            <p :class="current.warn && `text-warning`">{{ current.detail }}</p>
            <p v-if="current.warn">{{ outlook }}</p>
            <p v-if="refused !== undefined" role="alert" class="text-danger">{{ refused }}</p>
        </template>
        <template #actions>
            <Button v-if="previewable(current.job)" size="small" thumb tier="boring" @click="preview(current.job)">{{ t(`chat.chatLeftRunning.openInPreview`) }}</Button>
            <LeftRunningPresses :row="current" :held="!reachable || pressing(current.key)" @stop="stop(current)" />
        </template>
        <template v-if="rows.length > 1" #tail>
            <ChatDockList :count="`+${rows.length - 1}`" :header="t(`chat.chatLeftRunning.title`)">
                <p class="px-(--chat-card-inset) pb-1 text-muted">{{ outlook }}</p>
                <!-- One line each where there is room, in columns down the list; else the name on a line of its own with its glyphs, and what
                     happens next under it with the preview. The deadline and the port are the point of the row, so neither is ever cut. -->
                <div
                    class="grid max-h-[50dvh] grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 overflow-y-auto overscroll-contain pr-2 pb-2 pl-(--chat-card-inset) @xl:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto]"
                >
                    <div v-for="row in rows" :key="row.key" class="col-span-full grid grid-cols-subgrid items-center py-1.5" data-left-running-row>
                        <Icon :name="row.icon" :spin="row.spin" class="text-xs" :class="row.warn ? `text-warning` : row.icon === `spinner` ? `text-link` : `text-subtle`" />
                        <span class="truncate text-xs text-content" v-tooltip.top.overflow="row.label">{{ row.label }}</span>
                        <div class="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-4 @xl:contents">
                            <span class="@xl:col-start-3 @xl:row-start-1" :class="row.warn ? `text-warning` : `text-subtle`">{{ row.detail }}</span>
                            <Button
                                v-if="previewable(row.job)"
                                size="small"
                                thumb
                                tier="quiet"
                                class="@max-xl:-my-1 @max-xl:-ml-2.5 @max-xl:pointer-coarse:-ml-5 @xl:col-start-4 @xl:row-start-1"
                                @click="preview(row.job)"
                                >{{ t(`chat.chatLeftRunning.openInPreview`) }}</Button
                            >
                        </div>
                        <div class="col-start-3 row-start-1 flex items-center justify-end gap-0.5 @xl:col-start-5">
                            <LeftRunningPresses :row="row" :held="!reachable || pressing(row.key)" @stop="stop(row)" />
                        </div>
                    </div>
                </div>
                <p v-if="refused !== undefined" role="alert" class="px-(--chat-card-inset) pb-2 text-danger">{{ refused }}</p>
            </ChatDockList>
        </template>
    </ChatDockLine>
</template>
