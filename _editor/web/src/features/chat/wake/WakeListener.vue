<script setup lang="ts">
import { t } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { postDesktopNotice } from "../../../app/environments/desktopNotices";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { showsHomeChat } from "../../../lib/routes/home";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import { here, page, toHome } from "../../../lib/routes/links";
import { onScreen } from "../../../workbench/window/onScreen";
import { startAgent } from "../../../models/fleet/agentActions";
import { useWornModel } from "../../../models/providers/useWornModel";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { inCall } from "../../../models/calls/inCall";
import { handsFreeOn } from "../composer/voice/useComposerVoice";
import { sendsOnPause } from "../../../models/voice/voiceSend";
import { summonChat, summonTurn } from "../../../models/conversations/run/summon";
import { namedChoice } from "../../../models/conversations/accounts/shellModelPicking";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { homeConversation } from "../../../models/home/homeChat";
import { active, conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { chosenMic, MIC_KEY, rereadMic } from "../../../models/voice/micChoice";
import { useSpeechPlayer } from "../../../models/voice/speechPlayer";
import { answerAloud, cardAloud } from "../voice/answerAloud";
import { ANSWERING_MS, useWakeListener, WAKE_HOLD_MS } from "../../../models/voice/useWakeListener";
import { useWakeNames, wornBy } from "../../../models/voice/wakeNames";
import WakeCard from "./WakeCard.vue";
import WakeGlow from "./WakeGlow.vue";
import { type WakeConversation, WakeDelivery } from "./wakeDelivery";
import { startWakeDesktop } from "./wakeDesktop";
import { lastSaidAt } from "./wakeRoute";
import { wakeSeat } from "./wakeSeat";
import WakeTalk from "./WakeTalk.vue";
import { destinationLabel } from "./wakeWords";

// The roles' names, wired into this window: the listener (useWakeListener.ts) hears, the delivery (wakeDelivery.ts) decides
// where the words go, and this hands both the chat they act on. Mounted once, above every route of a desktop-sized main
// window (WorkspaceRuntime.vue), and on a phone's Home; a floating window has none, and the listener itself makes sure only
// one window of the browser holds the microphone.

const listener = useWakeListener();
const { settings } = useSandboxSettings();
const { activeSandboxId } = useSandbox();
const player = useSpeechPlayer();

const { names, answersTo } = useWakeNames();
const { modelOf } = useWornModel();
watch(
    names,
    (known) => {
        if (known !== undefined) {
            listener.listenFor(known.map(({ word }) => word));
        }
    },
    { immediate: true },
);
const roleCalled = (name: string | undefined) => names.value?.find(({ word }) => word === name)?.role;

// Deaf while a voice comes out of this page (unless talking over it is how it is stopped), and while a composer has the
// microphone. Not while one is still being made ready: that is seconds of a person talking to nobody.
watch(
    () => player.state.value === `speaking` && settings.value?.voice.interrupt !== true,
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
const assistant = computed(() => (showsHomeChat(route) ? homeConversation.value : undefined));
const open = (id: string): Conversation | undefined =>
    assistant.value?.conversationId === id ? assistant.value : conversations.value.find((conversation) => conversation.conversationId === id);
// Words that wait on the card are still the assistant's once the person has left Home, so it is kept for them.
let assistantMet: Conversation | undefined;
watch(assistant, (now) => (assistantMet = now ?? assistantMet), { immediate: true });
const boundFor = (id: string): Conversation | undefined => open(id) ?? (assistantMet?.conversationId === id ? assistantMet : undefined);

const asWake = (conversation: Conversation): WakeConversation => ({
    id: conversation.conversationId,
    title: conversation.title.value ?? undefined,
    name: answersTo(wornBy(conversation)),
    asking: conversation.transcript.awaitingDecision.value,
    running: conversation.turn.streaming.value,
    lastSaidAt: lastSaidAt(conversation.transcript.messages.value),
});

// The card put to the person last, by voice or by the window opened for its answer. For a while after it, words said to the
// agent by name are its answer too.
const ASKED_MS = 2 * 60_000;
let asked: { readonly id: string; readonly at: number } | undefined;
const askedOf = (id: string): boolean => asked?.id === id && Date.now() - asked.at < ASKED_MS;

const delivery: WakeDelivery = new WakeDelivery({
    now: Date.now,
    waitsForSend: () => !sendsOnPause(),
    lookup: (id) => {
        const conversation = open(id);
        return conversation === undefined ? undefined : asWake(conversation);
    },
    focused: () => (onScreen.value && assistant.value === undefined ? asWake(active.value) : undefined),
    assistant: () => (assistant.value === undefined ? undefined : asWake(assistant.value)),
    // Never landing by itself: anyone in the room can say the name, so what it opens waits for a person to land it.
    // allow(agent-runs): said aloud, with no button to pick on; it runs on what the role called names
    startNew: (text, name) => {
        const role = roleCalled(name);
        const pin = role === undefined ? undefined : modelOf(role);
        return startAgent(text === `` ? undefined : text, role?.id, pin && namedChoice(pin), { autoLand: false, caret: false, inPlace: assistant.value !== undefined });
    },
    runsOn: (name) => {
        const role = roleCalled(name);
        return role === undefined ? undefined : modelOf(role);
    },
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
        return conversation !== undefined && answerAloud(conversation, text) !== undefined;
    },
    reads: (id, text) => {
        const conversation = boundFor(id);
        const card = conversation === undefined ? undefined : cardAloud(conversation);
        return card?.answer(text) === undefined ? undefined : card.picks(text) ? `choice` : `own`;
    },
    asked: askedOf,
    // Said as part of the exchange (WakeTalk.vue), so the person may try again without the name.
    unclear: (id) =>
        void player.say(t(`chat.voiceCards.notUnderstood`), {
            key: `talk:${id}:unclear:${Date.now()}`,
            as: `plain`,
            lang: navigator.language,
            conversationId: id,
        }),
    expectRequest: listener.expectRequest,
    expectMore: (ms) => {
        if (ms === false) {
            listener.listenForName();
        } else {
            listener.addTo(ms === true ? undefined : ms);
        }
    },
    after: listener.after,
    stirring: () => listener.stirring.value,
    hold: () => listener.hold(WAKE_HOLD_MS),
    sent: () => listener.sound(`sent`),
    dropped: () => {
        listener.sound(`dropped`);
        // An answer taken back leaves its question open, and the next try needs no name either.
        const id = delivery.thread.value?.id;
        if (id !== undefined && askedOf(id) && boundFor(id)?.transcript.awaitingDecision.value === true) {
            listener.follow(ANSWERING_MS);
        }
    },
    notify: (what, to, text) => {
        if (onScreen.value) {
            return;
        }
        postDesktopNotice({
            key: `wake`,
            kind: what === `waiting` ? `asks` : `finished`,
            title: t(`chat.wake.notifyTitle`, { word: listener.word.value, destination: destinationLabel(to) }),
            body: text,
            path: to.route.kind !== `new` && to.route.id === assistant.value?.conversationId ? route.path : here(page.chat()),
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
    delivery.forget();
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

// The agent's own side of the exchange, for the surface: its voice as it is heard, and the question it is asking while it
// asks it and while the person may answer without the name.
const talking = computed(() => threadConversation.value !== undefined && player.state.value === `speaking` && player.speaking.value?.startsWith(`talk:${threadConversation.value.conversationId}:`) === true);
const asks = computed(() => {
    const conversation = threadConversation.value;
    const answerable = talking.value || listener.mode.value === `following`;
    return conversation !== undefined && answerable && conversation.transcript.awaitingDecision.value ? cardAloud(conversation)?.asks : undefined;
});
const wasAsked = (): void => {
    const id = threadConversation.value?.conversationId;
    asked = id === undefined ? undefined : { id, at: Date.now() };
};

const reveal = (id: string): void => {
    const conversation = open(id);
    if (conversation === undefined || conversation === assistant.value) {
        void router.push(toHome(activeSandboxId.value));
    } else if (assistant.value !== undefined) {
        void router.push({ path: route.path, query: homeTalkQuery({ conversationId: id }) });
    } else {
        summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: id, caret: true });
    }
};
</script>

<template>
    <WakeTalk
        v-if="threadConversation !== undefined"
        :key="threadConversation.conversationId"
        :conversation="threadConversation"
        :listener="listener"
        :busy="delivery.pending.value !== undefined"
        @asked="wasAsked"
    />
    <Teleport to="body">
        <WakeGlow :listener="listener" />
    </Teleport>
    <Teleport :to="wakeSeat ?? `body`">
        <WakeCard :listener="listener" :delivery="delivery" :talking="talking" :asks="asks" :seated="wakeSeat !== undefined" @open="reveal" @hush="player.stop" />
    </Teleport>
</template>
