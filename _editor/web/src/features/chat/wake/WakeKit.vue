<!-- The design kit's section on talking to the agent: the one surface (WakeSurface.vue) in every moment it has, over a voice
     that is made up. Nothing here listens: a microphone, a sandbox and a room are what it takes to see these otherwise. -->
<script setup lang="ts">
import { SectionHeader } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import { ANSWERING_MS, CALLED_MS, FOLLOWING_MS, type WakeReadiness } from "../../../models/voice/useWakeListener";
import type { Destination, PendingWake } from "./wakeDelivery";
import { GLANCE_MS, type WakeMoment, wakeMoment, type WakeSnapshot } from "./wakeMoment";
import WakeSurface from "./WakeSurface.vue";

const HEADING = `Talking to the agent`;
const NAME = `Teni`;
const OTHER = `Max`;

// Two syllables a second, louder and quieter, and a breath every few.
const voice = (): number => {
    const at = performance.now() / 1000;
    return Math.max(0, Math.sin(at * 11) * 0.4 + 0.45) * (Math.sin(at * 1.7) > -0.6 ? 0.85 : 0.05);
};

const chat: Destination = { route: { kind: `continue`, id: `a`, why: `screen` }, title: `Suggest cleaner view detail alternatives for the settings page` };
const fresh: Destination = { route: { kind: `new`, why: `asked` }, title: undefined };
const onModel: Destination = { ...fresh, runs: { provider: `claude`, model: `claude-opus-5-6`, effort: `high` } };
const card = (text: string, more: Partial<PendingWake> = {}): PendingWake => ({
    text,
    name: NAME,
    next: undefined,
    to: chat,
    instead: fresh,
    until: undefined,
    switched: false,
    unsure: false,
    ...more,
});
const saying = (words: string, settled = false, name: string | undefined = undefined): Partial<WakeSnapshot> => ({ addressed: { words, settled, name } });
const ASKS = { question: `Which store should the sessions live in?`, options: [`Redis`, `Postgres`, `In memory, on this machine alone`] };
const LONG = `Go through the checkout tests one by one and write down which of them fail on a slow machine. For each one say whether it waits on a timer or on the network, then fix the ones that wait on a timer and leave the rest alone. When that is done, run the whole suite three times in a row and tell me what is still not steady.`;
const missed = (why: NonNullable<WakeSnapshot[`missed`]>[`why`], words = ``): Partial<WakeSnapshot> => ({ missed: { why, words } });
const readying = (readiness: WakeReadiness): Partial<WakeSnapshot> => ({ readiness, held: true });

const REST: WakeSnapshot = {
    phase: `listening`,
    mode: `wake`,
    modeUntil: undefined,
    modeSpan: undefined,
    readiness: { state: `ready` },
    held: false,
    addressed: undefined,
    missed: undefined,
    pending: undefined,
    sent: undefined,
    cancelled: undefined,
    talking: false,
    asks: undefined,
    waitsForSend: false,
    news: undefined,
};

// A moment that runs out does so again and again.
const now = useNow(true, 200);
const runsOut = (span: number): number => (Math.floor(now.value / span) + 1) * span;

const shown = computed((): { readonly name: string; readonly now: Partial<WakeSnapshot> }[] => [
    { name: `called`, now: { mode: `called`, modeUntil: runsOut(CALLED_MS), modeSpan: CALLED_MS } },
    { name: `hearing`, now: saying(`fix the build and run the tests`) },
    { name: `writing`, now: saying(`fix the build and run the tests again`, true) },
    { name: `waiting`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`) } },
    { name: `waiting-later`, now: { waitsForSend: true, pending: card(`How are you?`, { to: fresh, instead: chat }) } },
    { name: `on-its-model`, now: { waitsForSend: true, mode: `adding`, pending: card(`Review what changed in the checkout.`, { to: onModel, instead: chat }) } },
    { name: `adding`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`), ...saying(`then open a pull`) } },
    { name: `said-send`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`), ...saying(`send it`) } },
    { name: `someone-else`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`), ...saying(`review it`, false, OTHER) } },
    { name: `going`, now: { mode: `adding`, pending: card(`Fix the build and run the tests again.`, { until: runsOut(GLANCE_MS) }) } },
    { name: `held`, now: { mode: `adding`, pending: card(`Fix the build and run the tests again.`) } },
    { name: `not-added`, now: { waitsForSend: true, pending: card(`Fix the build and run the tests again.`), ...missed(`misheard`, `the onions are in the fridge`) } },
    { name: `long`, now: { waitsForSend: true, mode: `adding`, pending: card(LONG, { instead: undefined }) } },
    { name: `sent`, now: { sent: { text: `Fix the build and run the tests again.`, to: chat, id: `a`, at: 0 } } },
    { name: `sent-new`, now: { sent: { text: `Fix the build and run the tests again.`, to: fresh, id: `a`, at: 0 } } },
    { name: `cancelled`, now: { cancelled: card(`Fix the build and run the tests again.`) } },
    { name: `speaking`, now: { talking: true } },
    { name: `following`, now: { mode: `following`, modeUntil: runsOut(FOLLOWING_MS), modeSpan: FOLLOWING_MS } },
    { name: `asking`, now: { talking: true, asks: ASKS } },
    { name: `asked`, now: { mode: `following`, modeUntil: runsOut(ANSWERING_MS), modeSpan: ANSWERING_MS, asks: ASKS } },
    { name: `misheard`, now: missed(`misheard`, `the onions are in the fridge`) },
    { name: `lost`, now: missed(`lost`, `fix the build and`) },
    { name: `elsewhere`, now: missed(`elsewhere`, `fix the build and run the tests`) },
    { name: `nothing-said`, now: missed(`timeout`) },
    { name: `connecting`, now: readying({ state: `connecting` }) },
    { name: `loading`, now: readying({ state: `loading` }) },
    { name: `downloading`, now: readying({ state: `downloading`, share: 0.42 }) },
    { name: `model-failed`, now: readying({ state: `failed` }) },
    { name: `switched-on`, now: { news: `on` } },
    { name: `needs-a-click`, now: { phase: `blocked` } },
    { name: `microphone-gone`, now: { phase: `failed`, news: `stopped` } },
]);
const states = computed(() =>
    shown.value.flatMap(({ name, now: differs }): { name: string; now: WakeSnapshot; moment: WakeMoment }[] => {
        const whole = { ...REST, ...differs };
        const moment = wakeMoment(whole);
        return moment === undefined ? [] : [{ name, now: whole, moment }];
    }),
);
const GONE = `No microphone`;
</script>

<template>
    <section class="flex flex-col gap-4">
        <SectionHeader :label="HEADING" :heading="2" />
        <div class="flex flex-col gap-10">
            <div v-for="{ name, now: at, moment } in states" :key="name" class="flex flex-col gap-2" :data-kit="`wake-${name}`">
                <span class="text-center text-3xs text-subtle">{{ name }}</span>
                <WakeSurface
                    :moment="moment"
                    :word="NAME"
                    :voice="voice"
                    :readiness="at.readiness"
                    :pending="at.pending"
                    :sent="at.sent"
                    :missed="at.missed"
                    :trouble="GONE"
                    enter-sends
                />
            </div>
        </div>
    </section>
</template>
