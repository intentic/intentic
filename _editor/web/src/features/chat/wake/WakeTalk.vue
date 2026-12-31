<script setup lang="ts">
import { computed, watch } from "vue";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { conversationView } from "../../../models/conversations/panel/useChat-view";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useSpeechPlayer } from "../../../models/voice/speechPlayer";
import { cardsAloud } from "../voice/answerAloud";
import { useVoiceTalk } from "../voice/useVoiceTalk";
import { finalReplyOf } from "../voice/voiceCards";
import { ANSWERING_MS, FOLLOWING_MS, WAKE_HOLD_MS, type WakeListener } from "../../../models/voice/useWakeListener";

// The agent answering out loud in the conversation a wake went to, as hands-free voice answers in a composer
// (useVoiceTalk): a finished turn said short, a card it stops on put to the person. Its words over, the person may answer
// back without the name for a moment (the listener's `following` window), a longer one where they were asked something. A
// turn that went on meanwhile leaves nothing to answer, so no window opens. Renderless; one per exchange, keyed by the
// conversation, so the next exchange starts with nothing said.

const { conversation, listener, busy } = defineProps<{
    conversation: Conversation;
    listener: WakeListener;
    /** The person's words wait to go: what there is to say comes after them. */
    busy: boolean;
}>();
/** The card waiting there was put to the person just now, so what they say next is most likely their answer. */
const emit = defineEmits<{ asked: [] }>();

const view = conversationView(computed(() => conversation));
const settings = useSandboxSettings().settings;
const player = useSpeechPlayer();

const { asking } = useVoiceTalk({
    voice: {
        on: computed(() => listener.phase.value === `listening`),
        speaking: listener.speaking,
        rest: (deaf) => listener.rest(`talk`, deaf),
        listening: computed(() => busy || listener.addressed.value !== undefined),
    },
    messages: view.messages,
    streaming: view.streaming,
    awaitingDecision: view.awaitingDecision,
    conversationId: () => conversation.conversationId,
    cards: cardsAloud(() => conversation),
    settings: computed(() => settings.value?.voice),
    player,
});

const answerBack = (): void => {
    const asks = asking.value !== undefined;
    if ((view.streaming.value && !asks) || busy || listener.addressed.value !== undefined) {
        return;
    }
    if (asks) {
        emit(`asked`);
    }
    const ms = asks || finalReplyOf(view.messages.value)?.trimEnd().endsWith(`?`) === true ? ANSWERING_MS : FOLLOWING_MS;
    listener.follow(ms);
    listener.hold(ms + WAKE_HOLD_MS);
};

// What this exchange's voice is saying: its keys are `talk:<conversation>:…` (useVoiceTalk).
const mine = (key: string | undefined): boolean => key?.startsWith(`talk:${conversation.conversationId}:`) === true;
watch(player.speaking, (now, before) => {
    if (mine(now) && asking.value !== undefined) {
        emit(`asked`);
    }
    if (mine(before) && !mine(now)) {
        answerBack();
    }
});
// Nothing said aloud when replies are off: the turn's end, or its stopping to ask, is the moment to answer back.
watch([() => view.streaming.value && asking.value === undefined, () => asking.value?.step], ([running, step], [ran, was]) => {
    if (settings.value?.voice.replies === false && ((ran === true && !running) || (step !== undefined && step !== was))) {
        answerBack();
    }
});
</script>

<template>
    <span hidden></span>
</template>
