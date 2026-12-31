<script setup lang="ts">
import type { IconName, TooltipValue } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import type { TranscriptBackgroundJob, TranscriptJobNews } from "@intentic/sandbox-contract/events/transcript";
import { computed, inject, ref, useTemplateRef } from "vue";
import type { BandTime } from "../../../models/conversations/transcript/rowTimes";
import { useAgents } from "../../../models/fleet/useAgents";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { useChatSurface } from "../../../models/conversations/tools/chatToolSurface";
import { jobPhase, portsLine } from "./jobPhase";
import { useT } from "@intentic/ui/i18n";
import { formatElapsed, ui } from "@intentic/ui";
import { useAudience } from "../../../app/useAudience";
import { plainToolWords } from "../../../lib/toolWords/toolWords";
import { useToolCalls } from "../../../models/conversations/tools/useToolCalls";
import ChatSpineNode from "./asides/ChatSpineNode.vue";
import ChatSpineWash from "./asides/ChatSpineWash.vue";
import ChatJobBody from "./ChatJobBody.vue";
import { TRANSCRIPT_HOLD } from "./useStickToBottom";

// The row a background job's start left, drawn with the job's live state off the conversation's card (AgentSummary.jobs).
// It is the job's one row: how it was going, as the sandbox told the agent at each stage, opens under it with its command
// (ChatJobBody) rather than standing between the agent's own rows.
// While it runs it is a row, since what it is doing is still news. Once it is over it is a step the agent took, like the
// call that started it, and with tool calls hidden it folds onto the spine as that call did (ChatTurnAsides): a dotted
// band, pressed open into this same row. Only the drawing folds; the transcript row and its job are left as they are.

const t = useT();

const props = defineProps<{
    job: TranscriptBackgroundJob;
    // What was said of it while it ran, oldest first (jobPhase.ts newsOnRow).
    news?: readonly TranscriptJobNews[];
    // An adjacent group owns the one disclosure for all its jobs.
    unfolded?: boolean;
    // What its band says of when it was (useStepGroups).
    time?: BandTime | undefined;
}>();
const emit = defineEmits<{ inspect: [] }>();

const { conversation } = usePaneView();
const { agentById } = useAgents();
const surface = useChatSurface();

const live = computed(() => agentById(conversation.value.conversationId)?.jobs?.find((entry) => entry.id === props.job.id));
const phase = computed(() => jobPhase(live.value));

const now = useNow(() => phase.value.kind === `running`);

const { maker } = useAudience();
const { showToolCalls } = useToolCalls();

// What the job is called. The agent's own description stands for itself; with none, the label IS the command line, which a
// maker is told as the act it is ("Running checks"), the same words its call's card uses. The command stays in the fold.
const shownLabel = computed(() =>
    maker.value && props.job.label === props.job.command ? plainToolWords({ name: `Bash`, target: props.job.command }) : props.job.label,
);

const glyph = computed<{ readonly name: IconName; readonly spin: boolean; readonly tone: string }>(() => {
    switch (phase.value.kind) {
        case `running`:
            return { name: `spinner`, spin: true, tone: `text-link` };
        case `finished`:
            return { name: `check`, spin: false, tone: `text-success` };
        case `failed`:
            return { name: `times`, spin: false, tone: `text-danger` };
        case `stopped`:
            return { name: `stop`, spin: false, tone: `text-subtle` };
        default:
            return { name: `terminal`, spin: false, tone: `text-subtle` };
    }
});

const status = computed(() => {
    const current = phase.value;
    if (current.kind === `untracked`) {
        return t(`chat.chatJobRow.untracked`, { clock: formatClock(props.job.startedAt) });
    }
    const [from, to] = current.kind === `running` ? [current.startedAt, now.value] : current.took;
    const elapsed = formatElapsed((to - from) / 1000);
    switch (current.kind) {
        case `running`:
            if (current.stopping !== undefined) {
                return t(`chat.chatJobRow.stopping`);
            }
            return current.handed === true
                ? t(`chat.chatJobRow.leftForYou`, { ports: portsLine(current.ports ?? []), elapsed })
                : t(`chat.chatJobRow.running`, { elapsed });
        case `stopped`:
            // Who ended it, said as the reader would: the turn's own ending is the sandbox's doing, not a failure.
            return current.by === `turn`
                ? t(`chat.chatJobRow.stoppedByTurn`, { elapsed })
                : current.by === `person`
                  ? t(`chat.chatJobRow.stoppedByYou`, { elapsed })
                  : t(`chat.chatJobRow.stoppedByAgent`, { elapsed });
        case `finished`:
            return t(`chat.chatJobRow.finished`, { elapsed });
        case `failed`:
            // An exit code is a developer's reading; a maker is told that it went wrong, and when.
            return maker.value ? t(`chat.chatJobRow.failedPlain`, { elapsed }) : t(`chat.chatJobRow.failed`, { code: current.exitCode, elapsed });
        default:
            return t(`chat.chatJobRow.ended`, { elapsed });
    }
});

// The pane the command runs in, while there is one to watch; a published page has no door to it.
const terminal = computed(() => (phase.value.kind === `running` && surface.watchTerminal !== undefined ? phase.value.session : undefined));

const news = computed(() => props.news ?? []);
const bodyOpen = ref(false);
const bodyTip = computed(() => {
    if (news.value.length === 0) {
        return bodyOpen.value ? t(`chat.chatJobRow.hideCommand`) : t(`chat.chatJobRow.showCommand`);
    }
    return bodyOpen.value ? t(`chat.chatJobRow.hideOutput`) : t(`chat.chatJobRow.showOutput`);
});
const toggleBody = (): void => {
    bodyOpen.value = !bodyOpen.value;
    if (bodyOpen.value) {
        emit(`inspect`);
    }
};

// Folded once it is over and the reader keeps tool calls hidden. A job the card no longer tracks is over too: it ran in a
// turn that is gone, and is most of what an old transcript holds.
const folds = computed(() => !props.unfolded && !showToolCalls.value && phase.value.kind !== `running`);
const failed = computed(() => phase.value.kind === `failed`);
const open = ref(false);
// Opening and shutting holds the band's place on screen, as a run's figure does (useStickToBottom's hold).
const spine = useTemplateRef<HTMLElement>(`spine`);
const hold = inject(TRANSCRIPT_HOLD, (_element, change) => change());
const toggle = (): void => hold(spine.value, () => (open.value = !open.value));
const tip = computed((): TooltipValue => ({ title: shownLabel.value, note: status.value }));
</script>

<template>
    <!-- Over, and folded: the band in the seam (`.chat-spine-wash` in chat.css), one step tall, the row's whole height. Open,
         the row under one mark in the gutter that folds it again. While it runs, or with tool calls shown, just the row. -->
    <div
        ref="spine"
        class="flex w-full min-w-0 flex-col gap-1"
        :class="folds ? [`chat-spine`, open ? `chat-spine-open` : `chat-spine-shut`] : undefined"
        :style="folds ? { '--wash-calls': 1 } : undefined"
    >
        <div v-if="folds" class="chat-spine-bar">
            <ChatSpineNode v-if="open" icon="chevron-up" :open="true" :label="t(`chat.chatJobRow.hideJob`)" :tip="tip" :failed="failed" @toggle="toggle" />
        </div>
        <ChatSpineWash v-if="folds && !open" :label="t(`chat.chatJobRow.showJob`)" :tip="tip" :failed="failed" :time="time" @toggle="toggle" />
        <template v-else>
            <!-- A META ROW (chat.css `.chat-meta`), the same as a notice: the state's glyph in the mark box on the column's edge, the
                 label on the hang. What sets it apart is the glyph still moving, not a box drawn round it. -->
            <div class="chat-meta flex max-w-full min-w-0 items-center gap-2 self-start py-0.5 text-2xs text-muted max-md:min-h-9 max-md:py-0">
                <!-- The label doubles as the fold of the command and what it printed, as a tool card's name does. -->
                <button
                    type="button"
                    class="flex min-w-0 items-center gap-2 self-stretch transition-colors hover:text-content"
                    :aria-expanded="bodyOpen"
                    v-tooltip.top="bodyTip"
                    @click="toggleBody"
                >
                    <span class="chat-mark"><Icon :name="glyph.name" :spin="glyph.spin" class="text-xs" :class="glyph.tone" /></span>
                    <span class="truncate">{{ shownLabel }}</span>
                    <!-- Only where output waits behind the row: a command alone is no reason to cut the name shorter. -->
                    <Icon v-if="news.length > 0" name="chevron-down" class="shrink-0 text-3xs text-subtle transition" :class="bodyOpen && `rotate-180`" aria-hidden="true" />
                </button>
                <!-- How long it has run, and on hover since when. -->
                <span
                    class="shrink-0 tabular-nums"
                    :class="phase.kind === `failed` ? `text-danger` : `text-subtle`"
                    v-tooltip.top="formatDateTime(job.startedAt)"
                    >{{ status }}</span
                >
                <button
                    v-if="terminal !== undefined"
                    type="button"
                    :class="ui.iconButton({ size: `xs`, tone: `subtle` }, `-mr-1`)"
                    v-tooltip.top="t(`chat.words.watchTerminal`)"
                    :aria-label="t(`chat.words.watchTerminal`)"
                    @click="surface.watchTerminal?.(terminal)"
                >
                    <Icon name="desktop" class="text-2xs" />
                </button>
            </div>
            <ChatJobBody v-if="bodyOpen" :command="job.command" :news="news" />
        </template>
    </div>
</template>
