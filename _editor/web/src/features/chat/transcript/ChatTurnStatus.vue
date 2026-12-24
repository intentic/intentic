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

// The live turn's status line (spinner, activity, elapsed), keyed off the conversation rather than a message bubble, so
// it can render before the turn's first frame opens one. Mounted in two places, ChatMessageView under a live bubble and
// ChatPane before one exists, exactly one of which is ever active.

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

// What the line says until the turn's request has left; the roster's step is still the last turn's then.
const preparing = computed(() => {
    const phase = conversation.value.turn.phase.value;
    const departure = departureOf(phase);
    if (departure === `waiting`) {
        return t(`chat.chatTurnStatus.preparingUnsent`);
    }
    return phase.kind === `composing` || phase.kind === `sending` || departure === `unheard` ? t(`chat.chatTurnStatus.preparing`) : undefined;
});

// The step in hand while it is what the line says. Read off its two words, not the roster's object, which is a new one
// on every broadcast. A maker is told the act instead (currentAction), and has no command to open.
const tool = computed(() => agent.value?.activity?.tool);
const target = computed(() => agent.value?.activity?.target);
const step = computed(() =>
    maker.value || preparing.value !== undefined || liveSubagents.value > 0 || ending.value !== undefined || providerRetry.value !== undefined
        ? undefined
        : liveStepOf(tool.value, target.value),
);
// The step the roster reports (tool and target, or the checklist item), so the line says what the agent is doing.
const loaderWord = computed(() => {
    if (preparing.value !== undefined) {
        return preparing.value;
    }
    if (liveSubagents.value > 0) {
        return t(`chat.chatTurnStatus.waitingOnSubagents`, { count: liveSubagents.value }, liveSubagents.value);
    }
    if (step.value !== undefined) {
        return `${step.value.tool} ${step.value.line}`;
    }
    return currentAction(agent.value?.activity) ?? t(`chat.chatTurnStatus.thinking`);
});

// THE STEP WHOLE, on a card the line raises (liveStep/useLiveStepPeek.ts): the line is one row and a command seldom is.
const peek = useLiveStepPeek();
const pill = useTemplateRef<HTMLElement>(`pill`);
const words = useTemplateRef<HTMLElement>(`words`);
let unstand: (() => void) | undefined;
onMounted(() => {
    if (pill.value !== null) {
        unstand = peek?.stand(pill.value);
    }
});
onBeforeUnmount(() => unstand?.());
// What a resting pointer is shown: nothing where the line already says it all. A press shows it either way, to copy.
const unsaid = (): LiveStep | undefined =>
    step.value?.shell?.cwd !== undefined || (words.value !== null && words.value.scrollWidth > words.value.clientWidth) ? step.value : undefined;
const onMove = (event: PointerEvent): void => {
    if (event.pointerType !== `touch`) {
        peek?.point(unsaid);
    }
};

// Countdown only when the harness reports nextAttemptAt; Codex reports just the attempt number, not a time. Past
// CLOCK_FROM_MS the instant replaces the countdown, since "165h 22m" is arithmetic and "Tue 15:45" is not.
const retryWait = computed(() => {
    const nextAttemptAt = providerRetry.value?.nextAttemptAt;
    if (nextAttemptAt === undefined) {
        return t(`chat.chatTurnStatus.retrying`);
    }
    // The sandbox stamped it, so it is counted down on the sandbox's clock.
    return nextAttemptAt - sandboxTime.value >= CLOCK_FROM_MS
        ? t(`chat.chatTurnStatus.retryingAt`, { when: formatWhen(nextAttemptAt, sandboxTime.value) })
        : t(`chat.chatTurnStatus.retryingIn`, { wait: formatElapsed((nextAttemptAt - sandboxTime.value) / 1000) });
});
// 529 is capacity, 429 is the account's rate limit, anything else is a fault; each implies a different fix. One whole
// sentence per cause, the countdown after its colon, since "the provider is" + a cause only joins up in English.
const retryLine = computed(() =>
    providerRetry.value?.status === 529
        ? t(`chat.chatTurnStatus.providerAtCapacity`, { retry: retryWait.value })
        : providerRetry.value?.status === 429
          ? t(`chat.chatTurnStatus.providerRateLimiting`, { retry: retryWait.value })
          : t(`chat.chatTurnStatus.providerNotResponding`, { retry: retryWait.value }),
);
</script>

<template>
    <!-- Status line, not a message: sits at the meta tier, sharing the assistant bubble's left padding. -->
    <div
        ref="pill"
        class="relative flex max-w-full items-center gap-2 self-start rounded-xl bg-overlay px-3 py-2 text-2xs text-muted"
        @pointerenter="peek?.arrive()"
        @pointermove="onMove"
        @pointerleave="peek?.leave()"
    >
        <template v-if="endingMeta">
            <Icon :name="endingMeta.icon" class="shrink-0 text-2xs" :class="endingMeta.class" />
            <span class="min-w-0 truncate">{{ endingMeta.label }}</span>
        </template>
        <template v-else>
            <ThinkingRosette class="shrink-0 text-2xs text-link" />
            <span v-if="providerRetry"
                >{{ retryLine }}
                <span class="text-subtle">{{ t(`chat.chatTurnStatus.attemptNothingLost`, { attempt: providerRetry.attempt }) }}</span></span
            >
            <template v-else>
                <!-- The step is the line's press, stretched over the whole of it. -->
                <button
                    v-if="step !== undefined && peek !== undefined"
                    ref="words"
                    type="button"
                    class="min-w-0 truncate text-left outline-none transition-colors after:absolute after:inset-0 after:rounded-xl hover:text-content focus-visible:after:ring-2 focus-visible:after:ring-primary-500/60 aria-expanded:text-content"
                    aria-haspopup="dialog"
                    :aria-expanded="peek.open.value"
                    @click="peek.press(step)"
                >
                    {{ loaderWord }}…
                </button>
                <span v-else class="min-w-0 truncate">{{ loaderWord }}…</span>
                <span v-if="loaderElapsed" class="shrink-0 text-subtle">({{ loaderElapsed }})</span>
            </template>
        </template>
    </div>
</template>
