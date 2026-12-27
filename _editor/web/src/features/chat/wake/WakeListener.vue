<script setup lang="ts">
import { WAKE_WORD_DEFAULT } from "@intentic/sandbox-contract/schemas/speech";
import { t } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { postDesktopNotice } from "../../../app/environments/desktopNotices";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { here, page, toHome } from "../../../lib/routes/links";
import { onScreen } from "../../../workbench/window/onScreen";
import { startAgent } from "../../../models/fleet/agentActions";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { inCall } from "../../../models/calls/inCall";
import { handsFreeOn } from "../composer/voice/useComposerVoice";
import { sendsOnPause } from "../../../models/voice/voiceSend";
import { summonChat, summonTurn } from "../../../models/conversations/run/summon";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { homeConversation } from "../../../models/home/homeChat";
import { active, conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { chosenMic, MIC_KEY, rereadMic } from "../../../models/voice/micChoice";
import { useSpeechPlayer } from "../../../models/voice/speechPlayer";
import { cardWords } from "../voice/useVoiceTalk";
import { spokenCardOf } from "../voice/voiceCards";
import { useWakeListener, WAKE_HOLD_MS } from "../../../models/voice/useWakeListener";
import WakeCard from "./WakeCard.vue";
import WakeGlow from "./WakeGlow.vue";
import { type WakeConversation, WakeDelivery } from "./wakeDelivery";
import { startWakeDesktop } from "./wakeDesktop";
import { lastSaidAt } from "./wakeRoute";
import { wakeSeat } from "./wakeSeat";
import WakeTalk from "./WakeTalk.vue";
import { destinationLabel } from "./wakeWords";

// The wake word, wired into this window: the listener (useWakeListener.ts) hears, the delivery (wakeDelivery.ts) decides
// where the words go, and this hands both the chat they act on. Mounted once, above every route of a desktop-sized main
// window (WorkspaceRuntime.vue), and on a phone's Home; a floating window has none, and the listener itself makes sure only
// one window of the browser holds the microphone.

const listener = useWakeListener();
const { settings } = useSandboxSettings();
const { activeSandboxId } = useSandbox();
const player = useSpeechPlayer();

// The sandbox names the word; until its settings are read, the default.
watch(
    () => settings.value?.voice.wake.word,
    (word) => {
        const next = word ?? WAKE_WORD_DEFAULT;
        if (listener.word.value !== next) {
            listener.word.value = next;
            // The sandbox listens for the name by ear, so it is told the new one.
            listener.reset();
        }
    },
    { immediate: true },
);

// Deaf while this page speaks (unless talking over it is how it is stopped), and while a composer has the microphone.
watch(
    () => player.speaking.value !== undefined && settings.value?.voice.interrupt !== true,
    (speaking) => listener.rest(`voice`, speaking),
    { immediate: true },
);
watch(handsFreeOn, (on) => listener.rest(`hands-free`, on), { immediate: true });
// And through a call, where whoever is on the other end may say the name too.
watch(inCall, (on) => listener.rest(`call`, on), { immediate: true });

// Another microphone picked (Settings ▸ Voice, here or in another window): listening moves to it.
watch(chosenMic, () => listener.reopen());

// The assistant, while Home is what the person looks at: it is not among the shell's chats, and everything said there is its.
const route = useRoute();
const router = useRouter();
const assistant = computed(() => (route.name === `home` ? homeConversation.value : undefined));
const open = (id: string): Conversation | undefined =>
    assistant.value?.conversationId === id ? assistant.value : conversations.value.find((conversation) => conversation.conversationId === id);
// Words that wait on the card are still the assistant's once the person has left Home, so it is kept for them.
let assistantMet: Conversation | undefined;
watch(assistant, (now) => (assistantMet = now ?? assistantMet), { immediate: true });
const boundFor = (id: string): Conversation | undefined => open(id) ?? (assistantMet?.conversationId === id ? assistantMet : undefined);

const asWake = (conversation: Conversation): WakeConversation => ({
    id: conversation.conversationId,
    title: conversation.title.value ?? undefined,
    asking: conversation.transcript.awaitingDecision.value,
    running: conversation.turn.streaming.value,
    lastSaidAt: lastSaidAt(conversation.transcript.messages.value),
});

const delivery = new WakeDelivery({
    now: Date.now,
    waitsForSend: () => !sendsOnPause(),
    lookup: (id) => {
        const conversation = open(id);
        return conversation === undefined ? undefined : asWake(conversation);
    },
    focused: () => (onScreen.value ? asWake(active.value) : undefined),
    assistant: () => (assistant.value === undefined ? undefined : asWake(assistant.value)),
    // Never landing by itself: anyone in the room can say the name, so what it opens waits for a person to land it.
    // allow(agent-runs): said aloud, with no button to pick on
    startNew: (text) => startAgent(text === `` ? undefined : text, undefined, undefined, { autoLand: false, caret: false }),
    continueIn: (id, text) => {
        const conversation = open(id);
        if (conversation === undefined || conversation === assistant.value) {
            // Home shows what is said to the assistant in its own list, so nothing is brought up for it.
            void boundFor(id)?.turn.say(text);
        } else {
            summonTurn(conversation, text, undefined, undefined, false);
        }
    },
    answer: (id, text) => {
        const conversation = boundFor(id);
        const card = conversation === undefined ? undefined : spokenCardOf(conversation.transcript.messages.value, cardWords());
        const answer = card?.answer(text);
        if (conversation === undefined || card === undefined || answer === undefined) {
            return false;
        }
        void conversation.requests.reply(card.requestId, answer);
        return true;
    },
    reads: (id, text) => {
        const conversation = boundFor(id);
        const card = conversation === undefined ? undefined : spokenCardOf(conversation.transcript.messages.value, cardWords());
        return card?.answer(text) === undefined ? undefined : card.picks(text) ? `choice` : `own`;
    },
    unclear: () => void player.say(t(`chat.voiceCards.notUnderstood`), { key: `wake:unclear:${Date.now()}`, as: `plain`, lang: navigator.language }),
    expectRequest: listener.expectRequest,
    expectMore: (ms) => {
        if (ms === false) {
            listener.listenForName();
        } else {
            listener.addTo(ms === true ? undefined : ms);
        }
    },
    after: listener.after,
    hold: () => listener.hold(WAKE_HOLD_MS),
    sent: () => listener.sound(`sent`),
    dropped: () => listener.sound(`dropped`),
    notify: (what, to, text) => {
        if (onScreen.value) {
            return;
        }
        postDesktopNotice({
            key: `wake`,
            kind: what === `waiting` ? `asks` : `finished`,
            title: t(`chat.wake.notifyTitle`, { word: listener.word.value, destination: destinationLabel(to) }),
            body: text,
            path: assistant.value === undefined ? here(page.chat()) : route.path,
            silent: true,
        });
    },
});
listener.onRequest(delivery.heard);
// The words on the card wait while more of them are being said.
watch(listener.addressed, (addressed) => delivery.keep(`speaking`, addressed !== undefined));

// Another sandbox, another set of conversations: nothing in flight or under way carries over.
watch(activeSandboxId, () => {
    listener.reset();
    delivery.cancel();
    delivery.thread.value = undefined;
});

const stopDesktop = startWakeDesktop(listener);
// Another window of this browser switched listening, paused it or picked another microphone: this one takes it up.
const otherWindow = (event: StorageEvent): void => {
    if (event.key?.startsWith(`intentic.wake.`) === true) {
        listener.reload();
    }
    if (event.key === MIC_KEY) {
        rereadMic();
    }
};
window.addEventListener(`storage`, otherWindow);
listener.start();
onBeforeUnmount(() => {
    window.removeEventListener(`storage`, otherWindow);
    listener.onRequest(() => {});
    delivery.dispose();
    stopDesktop();
    // A phone listens on its Home alone: left, there is nobody here to act on what is heard.
    listener.leave();
});

const threadConversation = computed(() => {
    const id = delivery.thread.value?.id;
    return id === undefined ? undefined : open(id);
});

const reveal = (id: string): void => {
    const conversation = open(id);
    if (conversation === undefined || conversation === assistant.value) {
        void router.push(toHome(activeSandboxId.value));
    } else {
        summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: id, caret: true });
    }
};
</script>

<template>
    <WakeTalk v-if="threadConversation !== undefined" :key="threadConversation.conversationId" :conversation="threadConversation" :listener="listener" />
    <Teleport to="body">
        <WakeGlow :listener="listener" />
    </Teleport>
    <Teleport :to="wakeSeat ?? `body`">
        <WakeCard :listener="listener" :delivery="delivery" :seated="wakeSeat !== undefined" @open="reveal" />
    </Teleport>
</template>
