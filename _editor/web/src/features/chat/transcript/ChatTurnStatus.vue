<script setup lang="ts">
import { formatElapsed, Icon } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed, onBeforeUnmount, onMounted, useTemplateRef } from "vue";
import { formatWhen } from "@intentic/ui/format";
import { agentStatusMeta, CLOCK_FROM_MS, currentAction } from "../../../models/agent-status/agentStatus-meta";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import { useAgents } from "../../../models/fleet/useAgents";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { useAudience } from "../../../app/useAudience";
import { departureOf } from "../../../models/conversations/session/runPhase";
import { type LiveStep, liveStepOf } from "./liveStep/liveStep";
import { useLiveStepPeek } from "./liveStep/useLiveStepPeek";
import ThinkingRosette from "./ThinkingRosette.vue";
import { useT } from "@intentic/ui/i18n";

// The live turn's status line: its mark, what it is doing, how long it has run. Keyed off the conversation rather than a
// message bubble, so it can render before the turn's first frame opens one. In a chat it is the live half of the turn's
// receipt (NoticeReceipt): one bare line of the meta lane at the turn's foot, whose place "Done in 1m 32s" takes when the
// turn ends. It was a filled chip of its own until 2026-12-29, the one box among those lines.

const t = useT();

const { conversation, streaming, ending } = usePaneView();
const { agentById } = useAgents();
const { maker } = useAudience();

// A turn a person ended reads as over from the press: the board card's own glyph and word for the ending, still, with no
// clock and nothing claimed about what it is doing, however long the last step takes to let go behind it.
const endingMeta = computed(() => (ending.value === undefined ? undefined : agentStatusMeta(ending.value)));

// Ticking clock behind elapsed/retry countdown, armed only while a turn is live and nobody has ended it.
const now = useNow(() => streaming.value && ending.value === undefined);

// `now` on the sandbox's clock, for its own stamps (sandboxClock.ts): M2's clock ran 96 s fast, and a turn a second old
// read "1m 36s" while a retry due in half a minute read "0s".
const sandboxTime = computed(() => sandboxNow(now.value));

// Start instant comes from the conversation, so a view mounted mid-turn starts its counter midway too; a turn attached
// to started on the sandbox's clock and is counted on it, one this window sent on this browser's. The readout is the shared
// elapsed format, so a turn that runs long reads "9m 12s" rather than "552s".
const loaderElapsed = computed(() => {
    const startedAt = conversation.value.turn.turnStartedAt.value;
    return startedAt === undefined
        ? undefined
        : formatElapsed(((conversation.value.turn.turnOnSandboxClock.value ? sandboxTime.value : now.value) - startedAt) / 1000);
});
const agent = computed(() => agentById(conversation.value.conversationId));
// Swaps to "Waiting on N subagents" once the turn is only waiting on children, matching the roster count.
const liveSubagents = computed(() => agent.value?.subagents?.running ?? 0);

// Replaces the loader word during a provider outage, so a silent turn reads as waiting, not hung.
const providerRetry = computed(() => conversation.value.turn.providerRetry.value);

// Until the turn's request has left, the line says it is being prepared; the roster's step is still the last turn's then.
const departure = computed(() => departureOf(conversation.value.turn.phase.value));
const preparing = computed(() => {
    const { kind } = conversation.value.turn.phase.value;
    return kind === `composing` || kind === `sending` || departure.value === `unheard` || departure.value === `waiting`;
});

// The step in hand while it is what the line says. Read off its two words, not the roster's object, which is a new one
// on every broadcast. A maker is told the act instead (currentAction), and has no command to open.
const tool = computed(() => agent.value?.activity?.tool);
const target = computed(() => agent.value?.activity?.target);
const step = computed(() =>
    maker.value || preparing.value || liveSubagents.value > 0 || ending.value !== undefined || providerRetry.value !== undefined
        ? undefined
        : liveStepOf(tool.value, target.value),
);

// THE STEP WHOLE, on a card the line raises (liveStep/useLiveStepPeek.ts): the line is one row and a command seldom is.
const peek = useLiveStepPeek();
const line = useTemplateRef<HTMLElement>(`line`);
const reached = useTemplateRef<HTMLElement>(`reached`);
let unstand: (() => void) | undefined;
onMounted(() => {
    if (line.value !== null) {
        unstand = peek?.stand(line.value);
    }
});
onBeforeUnmount(() => unstand?.());
// What a resting pointer is shown: nothing where the line already says it all. A press shows it either way, to copy.
const unsaid = (): LiveStep | undefined =>
    step.value?.shell?.cwd !== undefined || (reached.value !== null && reached.value.scrollWidth > reached.value.clientWidth) ? step.value : undefined;
const onMove = (event: PointerEvent): void => {
    if (event.pointerType !== `touch`) {
        peek?.point(unsaid);
    }
};

// Countdown only when the harness reports nextAttemptAt; Codex reports just the attempt number, not a time, which is then
// the one sign that it is getting anywhere. Past CLOCK_FROM_MS the instant replaces the countdown, since "165h 22m" is
// arithmetic and "Tue 15:45" is not.
const retryWait = ({ nextAttemptAt, attempt }: NonNullable<typeof providerRetry.value>): string => {
    if (nextAttemptAt === undefined) {
        return t(`chat.chatTurnStatus.retryingAttempt`, { attempt });
    }
    // The sandbox stamped it, so it is counted down on the sandbox's clock.
    return nextAttemptAt - sandboxTime.value >= CLOCK_FROM_MS
        ? t(`chat.chatTurnStatus.retryingAt`, { when: formatWhen(nextAttemptAt, sandboxTime.value) })
        : t(`chat.chatTurnStatus.retryingIn`, { wait: formatElapsed((nextAttemptAt - sandboxTime.value) / 1000) });
};
// 529 is capacity, 429 is the account's rate limit, anything else is a fault; each implies a different fix.
const outage = (status: number | undefined): string => {
    switch (status) {
        case 529:
            return t(`chat.chatTurnStatus.providerAtCapacity`);
        case 429:
            return t(`chat.chatTurnStatus.providerRateLimiting`);
        default:
            return t(`chat.chatTurnStatus.providerNotResponding`);
    }
};

// What the line says where it is not a step: the words, the clock beside them, and what else is true of the wait. An
// outage is counted to its next try, never from the turn's start.
const said = computed((): { readonly words: string; readonly clock?: string | undefined; readonly note?: string | undefined } => {
    const retry = providerRetry.value;
    if (retry !== undefined) {
        return { words: outage(retry.status), note: retryWait(retry) };
    }
    const clock = loaderElapsed.value;
    if (preparing.value) {
        return { words: t(`chat.chatTurnStatus.preparing`), clock, note: departure.value === `waiting` ? t(`chat.chatTurnStatus.notSentYet`) : undefined };
    }
    if (liveSubagents.value > 0) {
        return { words: t(`chat.chatTurnStatus.waitingOnSubagents`, { count: liveSubagents.value }, liveSubagents.value), clock };
    }
    return { words: currentAction(agent.value?.activity) ?? t(`chat.chatTurnStatus.thinking`), clock };
});
</script>

<template>
    <!-- As tall as every line of the meta lane, its mark in the mark box: the receipt that takes its place moves nothing. -->
    <div
        ref="line"
        class="relative flex min-h-7 max-w-full min-w-0 items-center gap-x-2 self-start text-2xs text-subtle"
        data-turn-status
        @pointerenter="peek?.arrive()"
        @pointermove="onMove"
        @pointerleave="peek?.leave()"
    >
        <template v-if="endingMeta">
            <span class="chat-mark"><Icon :name="endingMeta.icon" class="text-xs" :class="endingMeta.class" /></span>
            <span class="min-w-0 truncate text-muted">{{ endingMeta.label }}</span>
        </template>
        <template v-else>
            <span class="chat-mark"><ThinkingRosette class="text-xs" :class="providerRetry ? `text-warning` : `text-link`" /></span>
            <!-- The step is the line's press, stretched over the whole of it; plain words where no card can show it whole. -->
            <template v-if="step">
                <component
                    :is="peek ? `button` : `span`"
                    :type="peek ? `button` : undefined"
                    class="flex min-w-0 items-center gap-x-2 text-left"
                    :class="
                        peek &&
                        `outline-none transition-colors after:absolute after:inset-0 after:rounded-md hover:text-content focus-visible:after:ring-2 focus-visible:after:ring-primary-500/60 aria-expanded:text-content`
                    "
                    :aria-haspopup="peek ? `dialog` : undefined"
                    :aria-expanded="peek?.open.value"
                    @click="peek?.press(step)"
                >
                    <span class="shrink-0 text-muted">{{ step.tool }}</span>
                    <span ref="reached" class="min-w-0 truncate font-mono">{{ step.line }}</span>
                </component>
                <span v-if="loaderElapsed" class="shrink-0 tabular-nums">{{ loaderElapsed }}</span>
            </template>
            <!-- Two facts take a second line in a narrow chat rather than losing the end of each: a cut countdown says nothing. -->
            <span v-else-if="said.note" class="flex min-w-0 flex-wrap items-center gap-x-2 tabular-nums">
                <span class="flex items-center gap-x-2">
                    <span class="text-muted">{{ said.words }}</span>
                    <span v-if="said.clock" class="shrink-0">{{ said.clock }}</span>
                    <span aria-hidden="true">·</span>
                </span>
                <span>{{ said.note }}</span>
            </span>
            <template v-else>
                <span class="min-w-0 truncate text-muted">{{ said.words }}</span>
                <span v-if="said.clock" class="shrink-0 tabular-nums">{{ said.clock }}</span>
            </template>
        </template>
    </div>
</template>
