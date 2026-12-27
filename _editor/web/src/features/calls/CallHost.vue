<!-- CALLS IN THIS WINDOW, above every route: what rings, the call it is in and its sound, wherever the person goes. -->
<script setup lang="ts">
import { loadChunk, useDevice } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, defineAsyncComponent, onScopeDispose, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { postDesktopNotice, withdrawDesktopNotice } from "../../app/environments/desktopNotices";
import { nativeKeepsCalls } from "../../app/environments/nativeApp";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { here, page } from "../../lib/routes/links";
import { callSeat } from "../../models/calls/callSeat";
import { ringIn } from "../../models/calls/ringtone";
import { dismissTrouble, joinCall, keepPrepared, prepareAnswer, startCall, useCalls } from "../../models/calls/useCalls";
import { hold } from "../../workbench/notifications/notifications";
import { onScreen } from "../../workbench/window/onScreen";
import CallCard from "./CallCard.vue";
import CallLine from "./CallLine.vue";
import { namesOf, seatName, troubleWords } from "./callPeople";
import CallSound from "./CallSound.vue";
import RingCard from "./RingCard.vue";

const CallStage = defineAsyncComponent(() => loadChunk(() => import(`./CallStage.vue`)));

const { current, spread, trouble, rings } = useCalls();
const { mobile } = useDevice();
const route = useRoute();
const router = useRouter();
const people = computed(() => current.value?.session.people.value ?? []);

/* WHAT RINGS. Its answer is made ready meanwhile, in the windows somebody may press it in; one of them rings aloud, unless
   the person is on a call, where the card alone says it, or the phone's app rings for a page nobody looks at. */
watch(
    [rings, onScreen],
    ([now, looked]) => {
        keepPrepared(new Set(now.map((call) => call.id)));
        const sandbox = activeSandboxId.value;
        if (looked && sandbox !== undefined) {
            now.forEach((call) => prepareAnswer(sandbox, call));
        }
    },
    { immediate: true },
);
watch(
    () => rings.value.length > 0 && current.value === undefined && (onScreen.value || !nativeKeepsCalls()),
    (on, _, done) => {
        if (on) {
            done(ringIn());
        }
    },
    { immediate: true },
);
onScopeDispose(() => keepPrepared(new Set()));

// The desktop app's window out of sight: the system says it, and a press brings the window to its conversation.
const noticeKey = (call: string): string => `call:${call}`;
const noticed = new Set<string>();
watch(
    [rings, onScreen],
    ([now, looked]) => {
        for (const id of noticed) {
            if (looked || !now.some((call) => call.id === id)) {
                noticed.delete(id);
                withdrawDesktopNotice(noticeKey(id));
            }
        }
        for (const call of looked ? [] : now.filter((each) => !noticed.has(each.id))) {
            noticed.add(call.id);
            postDesktopNotice({ key: noticeKey(call.id), kind: `asks`, title: call.by, body: t(call.video ? `calls.videoCall` : `calls.voiceCall`), path: here(page.messages(call.contact)), silent: true });
        }
    },
    { immediate: true },
);

/* THE CARDS, in the notices' lane. */
onScopeDispose(hold(`calls:ring`, () => (rings.value[0] === undefined ? undefined : { kind: `call`, title: rings.value[0].by, body: RingCard })));
onScopeDispose(
    hold(`calls:current`, () =>
        current.value === undefined || spread.value || callSeat.value !== null ? undefined : { kind: `call`, title: namesOf(people.value.map((person) => seatName(person.seat)), t), body: CallCard },
    ),
);
onScopeDispose(
    hold(`calls:trouble`, () => {
        const told = trouble.value;
        if (told === undefined) {
            return undefined;
        }
        const { title, detail } = troubleWords(told.what, t);
        const again = told.what.kind === `notTaken` && current.value === undefined;
        return {
            kind: `condition`,
            tone: `problem`,
            icon: told.what.kind === `notTaken` ? `phone` : undefined,
            title,
            ...(detail === undefined ? {} : { detail }),
            ...(again ? { actions: [{ label: t(`calls.again`), run: () => startCall([told.contact], told.video) }] } : {}),
            dismiss: dismissTrouble,
        };
    }),
);

/* A PHONE holds a call as phones do: with the whole screen, until it is put away. */
watch(current, (now, before) => {
    if (now !== undefined && before === undefined && mobile.value) {
        spread.value = true;
    }
});

/* OPENED FROM A NOTIFICATION (public/sw.js): `?call` names what rang, and `&answer` that it was answered there. The camera
   stays off: whoever pressed Answer on a locked screen has not seen what it would show. */
const ASKED_MS = 20_000;
const asked = computed(() => (typeof route.query[`call`] === `string` ? route.query[`call`] : undefined));
const settle = (): void => {
    const { call: _call, answer: _answer, ...query } = route.query;
    void router.replace({ query });
};
watch(
    [asked, rings],
    ([id, now], _, done) => {
        const call = now.find((each) => each.id === id);
        const sandbox = activeSandboxId.value;
        if (id === undefined || sandbox === undefined) {
            return;
        }
        if (call === undefined) {
            // The sandbox may still be waking up, or somebody else answered.
            const waited = setTimeout(settle, ASKED_MS);
            done(() => clearTimeout(waited));
            return;
        }
        const answers = route.query[`answer`] !== undefined;
        settle();
        if (answers) {
            void joinCall(sandbox, call, false);
        }
    },
    { immediate: true },
);
</script>

<template>
    <template v-if="current !== undefined">
        <template v-for="person in people" :key="person.seat.id">
            <CallSound v-if="person.link !== undefined" :link="person.link" />
        </template>
        <Transition
            appear
            enter-active-class="transition-[opacity,scale] duration-(--motion-base) ease-smooth"
            leave-active-class="transition-[opacity,scale] duration-(--motion-base) ease-smooth"
            enter-from-class="scale-[0.98] opacity-0"
            leave-to-class="scale-[0.98] opacity-0"
        >
            <CallStage v-if="spread" :call="current" />
        </Transition>
        <Teleport v-if="callSeat !== null && !spread" :to="callSeat">
            <CallLine :call="current" class="border-b border-line-subtle bg-card" />
        </Teleport>
    </template>
</template>
