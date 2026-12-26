<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { answerableAsk, answerFromBoard, type BoardAnswer } from "../../models/fleet/presses/boardAnswer";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";

// The permission a card's turn waits on, answered where the card is drawn: one row, what it asks on the left and Allow
// once and Skip on the right, as the card's other fact-and-press rows sit. "Approve →" used to open a page with nothing
// to approve, and the chat it now opens may still be loading; the rest of the answers (always, a No that stops the
// turn) stay on the chat's own card, which says what each would do.
//
// A request holding a program carries it, and pointing at the line raises it in the board's peek, highlighted as the chat card
// shows it (CommandPeek): nobody should have to allow a command they have not seen.

const t = useT();
const props = defineProps<{
    agent: FleetAgent;
    disabled?: boolean;
}>();

const ask = computed(() => answerableAsk(props.agent));
const line = computed(() => (ask.value === undefined || ask.value.ask === `` ? t(`agents.agentStatus.permission`) : ask.value.ask));
const program = computed(() => ask.value?.program);
// Which answer is on its way, so the other is pressed out until the sandbox answers.
const sending = ref<BoardAnswer | undefined>(undefined);
const refused = ref(false);

const answer = async (choice: BoardAnswer): Promise<void> => {
    const waiting = ask.value;
    if (waiting === undefined || sending.value !== undefined) {
        return;
    }
    sending.value = choice;
    refused.value = false;
    try {
        refused.value = !(await answerFromBoard(props.agent, waiting, choice));
    } finally {
        sending.value = undefined;
    }
};
</script>

<template>
    <div v-if="ask !== undefined" class="flex min-w-0 flex-col gap-1">
        <!-- A finger has no hover to read the rest with, so there the words are whole and the presses go under them. -->
        <div class="flex min-w-0 items-center gap-2 pointer-coarse:flex-wrap pointer-coarse:justify-end">
            <!-- Dotted under the words when there is a command behind them: the cue that resting on them shows it (the board's peek, `data-peek-at`). -->
            <p class="flex min-w-0 flex-1 items-center gap-1.5 text-2xs leading-snug text-content pointer-coarse:basis-full" data-permission-ask :data-peek-at="program === undefined ? undefined : `command`">
                <Icon name="shield" class="shrink-0 text-2xs text-accent" /><span
                    class="truncate pointer-coarse:whitespace-normal pointer-coarse:wrap-anywhere"
                    :class="program !== undefined && `underline decoration-subtle decoration-dotted underline-offset-3`"
                    >{{ line }}</span
                >
            </p>
            <div class="flex shrink-0 items-center gap-1">
                <Button tier="accent" size="small" :disabled="disabled || sending !== undefined" class="whitespace-nowrap" @click.stop="answer(`once`)">
                    <Icon :name="sending === `once` ? `spinner` : `check`" :spin="sending === `once`" />{{ t(`chat.chatMessageView.allowOnce`) }}
                </Button>
                <!-- The chat card's "skip this, keep going": this one call refused, the turn left to carry on without it. -->
                <Button
                    size="small"
                    tier="quiet"
                    :disabled="disabled || sending !== undefined"
                    v-tooltip.top="{ title: t(`ui.action.skip`), note: t(`chat.chatMessageView.skipCall`) }"
                    class="whitespace-nowrap"
                    @click.stop="answer(`skip`)"
                >
                    <Icon :name="sending === `skip` ? `spinner` : `forward`" :spin="sending === `skip`" />{{ t(`agents.agentCard.skip`) }}
                </Button>
            </div>
        </div>
        <p v-if="refused" class="text-2xs text-danger">{{ t(`agents.agentCard.answerNotTaken`) }}</p>
    </div>
</template>
