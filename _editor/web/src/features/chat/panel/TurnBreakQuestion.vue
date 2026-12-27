<script setup lang="ts">
import type { TurnBreak, TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { SegmentedControl } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useAgents } from "../../../models/fleet/useAgents";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { breakAnswers, effectivePolicy, sandboxPolicy } from "../../../models/conversations/endings/turnBreak";

// One wall's one question, asked where the wall stands in the chat: "Next", the answers as one segmented control, and on
// the same line what the chosen answer will do. Every wall a chat can stop at asks it through here (the pick-up card for
// a spent allowance, an outage or a stopped turn, ChatContinueStrip; the held line for low memory, ChatHeldMessages), so
// the same question reads, moves and saves the same way wherever it is asked. The settings row asks it for the whole
// sandbox (AgentRecovery), in the same words; no menu asks it a second time.
// `inline` asks it inside the held line, beside the press it is the other way to: the answers alone, with neither
// "Next" before them nor a line after them, since the picked pill already says what it will do. Their words stay whole:
// cut to "Wait" and "Auto-send" they no longer said what either does (2026-11-25).

const props = defineProps<{
    ending: TurnBreak;
    conversationId: string;
    // The sibling account a `move` would go to; without one no move is offered (breakAnswers).
    account?: string | undefined;
    // What an answer will actually do and when ("Goes by itself about 15s", "Moving to second now"), told in that pill's
    // hover beside its brief rather than as a line of its own; undefined adds nothing (an answer to wait).
    describe?: (answer: TurnBreakPolicy) => string | undefined;
    // Shown but not pressable: no sandbox to write to, or no live session to answer for.
    disabled?: boolean;
    // Hung off the right edge, under a held message's line, rather than across a card of its own.
    end?: boolean;
    // Among the held line's presses: no "Next", no line after (above).
    inline?: boolean;
    // The answer in force where it is not the saved one: a turn somebody gave a time to goes again whatever the answer says,
    // and at that time, so its pill's hover leaves out the brief that names the reset.
    standing?: TurnBreakPolicy | undefined;
    // When "Send again" sends, said on that pill, and whether pressing it once picked opens what sets it (`time`, below).
    when?: string | undefined;
    timed?: boolean;
    timeOpen?: boolean;
    // Called once the answer is saved, for what only the asker can do about it (start watching for an outage's retry,
    // move a held turn now). A prop rather than an emit, so the asker's listener still answers when the write lands after
    // this control is gone (a tab switched mid-save): Vue drops an emit from an unmounted component, and the move the
    // pill promised would never happen. Read at the press, so it is the asker of that answer that is told.
    onChosen?: (answer: TurnBreakPolicy) => void;
}>();
const emit = defineEmits<{ time: [pill: HTMLElement] }>();

const t = useT();
const { reachable } = useSandbox();
const { settings } = useSandboxSettings();
const { agentById, setBreakPolicy } = useAgents();

// Each pill's hover: its own name, the one consequence that tells it from the others, and what it would do now.
const options = computed(() =>
    breakAnswers(props.ending, props.account).map((answer) => ({
        label: answer.label,
        value: answer.value,
        icon: answer.icon,
        ...(answer.value === `resend` ? { detail: props.when, menu: props.timed === true } : {}),
        title: { title: answer.label, note: [answer.value === props.standing ? undefined : answer.brief, props.describe?.(answer.value)].filter((part) => part !== undefined).join(` · `) },
    })),
);

// Held while a write is in flight, so the pill moves under the finger rather than after the round trip; cleared either
// way, so a refused write snaps back to what the daemon actually holds.
const pending = ref<TurnBreakPolicy>();
// Why the last answer didn't save; about that question only, so a new wall starts without it.
const refused = ref<string>();
watch(
    () => props.ending,
    () => {
        refused.value = undefined;
    },
);

// Read through the same fold every other surface uses (this conversation's override, else the sandbox-wide answer), so
// this control, the settings row and the card's menu cannot disagree about what is armed.
const answer = computed<TurnBreakPolicy>({
    get: () => pending.value ?? props.standing ?? effectivePolicy(props.ending, agentById(props.conversationId), settings.value),
    set: (next) => void choose(next),
});
const choose = async (next: TurnBreakPolicy): Promise<void> => {
    const wall = props.ending;
    if (!reachable.value) {
        return;
    }
    const told = props.onChosen;
    pending.value = next;
    refused.value = undefined;
    try {
        // Writing the sandbox's own answer clears the override instead of freezing a copy of a default this conversation
        // would then quietly stop following.
        await setBreakPolicy(props.conversationId, wall, next === sandboxPolicy(wall, settings.value) ? null : next);
        told?.(next);
    } catch (error) {
        // Left as it stands: a control that moved on a failed write would claim an automation nobody armed. The snap
        // back alone is easy to miss, so the line says why.
        refused.value = messageOr(error, t(`chat.chatContinueStrip.answerNotSaved`));
    } finally {
        pending.value = undefined;
    }
};

</script>

<template>
    <div v-if="options.length > 1" class="flex flex-wrap items-center gap-x-2 gap-y-1" :class="end === true && `justify-end`">
        <span v-if="inline !== true" class="shrink-0 text-subtle">{{ t(`chat.turnBreak.next`) }}</span>
        <SegmentedControl
            v-model="answer"
            :options="options"
            size="xs"
            :wrap="true"
            :aria-label="t(`chat.turnBreak.nextQuestion`)"
            :menu-open="timeOpen"
            class="shrink-0"
            :class="{ 'pointer-events-none opacity-60': disabled === true || !reachable }"
            @menu="(_answer, pill) => emit(`time`, pill)"
        />
    </div>
    <span v-if="refused !== undefined" role="alert" class="text-2xs text-danger" :class="inline === true && `w-full text-right`">{{ refused }}</span>
</template>
