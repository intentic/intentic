<script setup lang="ts">
import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { formatElapsed, type IconName, ui } from "@intentic/ui";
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
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { portsLine, runningJobs } from "../../transcript/jobPhase";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import ChatDockRow from "../dock/ChatDockRow.vue";

// What a chat whose turn is over still has going, at the foot of the transcript where a reader looks to see whether it
// is done: the jobs the turn left (the ones it waits on, which wake it when they exit, and the servers it left running
// for the person) and the watches it armed. The transcript rows that started them scroll away; the status bar's count
// says how many, not that the chat is not finished. Absent while a turn streams, whose own status line speaks for it.

const t = useT();

const { conversation, streaming } = usePaneView();
const { agentById, stopJob, stopWatching } = useAgents();
const { reachable } = useSandbox();
const surface = useChatSurface();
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

interface Row {
    readonly key: string;
    readonly icon: IconName;
    readonly spin: boolean;
    readonly label: string;
    readonly detail: string;
    // Said in the warning hue: a command at a prompt, which only a press or a person typing ends.
    readonly warn: boolean;
    readonly job?: AgentJob;
    readonly watch?: AgentWatch;
}

// The port Preview opens a server left for the person on; none while the sandbox has not seen it listen.
const portOf = (job: AgentJob): number | undefined => job.ports?.[0];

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

const rows = computed((): readonly Row[] => [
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
const press = (row: Row, act: () => Promise<void>): void => {
    void stops.run(row.key, {
        what: t(`chat.chatLeftRunning.stoppingRow`, { label: row.label }),
        failed: t(`chat.chatLeftRunning.stopFailed`),
        done: () => t(`chat.chatLeftRunning.stoppedRow`, { label: row.label }),
        task: act,
    });
};

const nothingStopped = (reason: string): string => t(`chat.chatLeftRunning.nothingStopped`, { reason });
const stop = (row: Row): void => {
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
// Offered only with a port to open: on 2026-11-05 four servers handed over with `ports: []` each showed the button, and
// a press did nothing at all.
const previewable = (job: AgentJob | undefined): job is AgentJob => job?.handed === true && job.stoppedBy === undefined && portOf(job) !== undefined;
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
    <ChatDockRow
        v-if="visible"
        :icon="wakes ? `clock` : `server`"
        :tone="atPrompt ? `warning` : `quiet`"
        :title="t(`chat.chatLeftRunning.title`)"
        class="chat-left-running"
        role="status"
    >
        <template #detail>{{
            atPrompt ? t(`chat.chatLeftRunning.stuckAtPrompt`) : wakes ? t(`chat.chatLeftRunning.wakes`) : t(`chat.chatLeftRunning.leftForYou`)
        }}</template>
        <!-- Name above what happens next, so a narrow pane cuts neither: the deadline and the port are the point of the row.
             Each row is the card's own header one step in: its glyph in a box the header glyph's width, standing on the name's
             line as the header's stands on the title's. Centred on the two lines (until 2026-11-24) it sat on neither, a stray
             mark between the card's words and the row's rather than the row's bullet. The presses stay centred on the row. -->
        <div v-for="row in rows" :key="row.key" class="flex min-w-0 items-start gap-(--chat-card-gap) border-t border-line py-1.5 first:border-t-0 first:pt-0 last:pb-0">
            <span class="flex h-4 w-(--chat-card-mark) shrink-0 items-center justify-center" aria-hidden="true">
                <Icon :name="row.icon" :spin="row.spin" class="text-xs" :class="row.warn ? `text-warning` : row.icon === `spinner` ? `text-link` : `text-subtle`" />
            </span>
            <div class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-content" v-tooltip.top.overflow="row.label">{{ row.label }}</span>
                <span :class="row.warn ? `text-warning` : `text-subtle`">{{ row.detail }}</span>
            </div>
            <div class="flex shrink-0 items-center gap-0.5 self-center">
                <button
                    v-if="previewable(row.job)"
                    type="button"
                    :class="ui.textButton({ tone: `quiet`, size: `xs` })"
                    @click="preview(row.job)"
                >
                    {{ t(`chat.chatLeftRunning.openInPreview`) }}
                </button>
                <button
                    v-if="row.job !== undefined && surface.watchTerminal !== undefined"
                    type="button"
                    class="touch-target flex items-center rounded p-1 transition-colors hover:bg-overlay hover:text-content"
                    v-tooltip.top="t(`chat.words.showTerminal`)"
                    :aria-label="t(`chat.words.watchInTerminal`)"
                    @click="surface.watchTerminal(row.job.session)"
                >
                    <Icon name="desktop" class="text-2xs" />
                </button>
                <button
                    v-if="row.job?.stoppedBy === undefined"
                    type="button"
                    :class="ui.textButton({ tone: `quiet`, size: `xs` })"
                    :disabled="!reachable || pressing(row.key)"
                    v-tooltip.top="{
                        title: row.watch !== undefined ? t(`chat.chatLeftRunning.disarm`) : t(`chat.chatLeftRunning.endNow`),
                        note: t(`chat.chatLeftRunning.chatWontWake`),
                    }"
                    @click="stop(row)"
                >
                    {{ row.watch === undefined ? t(`ui.action.stop`) : row.watch.once === true ? t(`chat.noticeWatchStop.callOff`) : t(`agents.words.stopWatching`) }}
                </button>
            </div>
        </div>
        <p v-if="refused !== undefined" role="alert" class="pt-1.5 text-danger">{{ refused }}</p>
    </ChatDockRow>
</template>
