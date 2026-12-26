<!-- The design kit's section on talking to the agent: the one surface (WakeSurface.vue) in every moment it has, over a voice
     that is made up. Nothing here listens: a microphone, a sandbox and a room are what it takes to see these otherwise. -->
<script setup lang="ts">
import { SectionHeader } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import { CALLED_MS, FOLLOWING_MS, type WakeReadiness } from "../../../models/voice/useWakeListener";
import { type Destination, GLANCE_MS, type PendingWake } from "./wakeDelivery";
import { type WakeMoment, wakeMoment, type WakeSnapshot } from "./wakeMoment";
import WakeSurface from "./WakeSurface.vue";

const HEADING = `Talking to the agent`;
const NAME = `Leon`;

// Two syllables a second, louder and quieter, and a breath every few.
const voice = (): number => {
    const at = performance.now() / 1000;
    return Math.max(0, Math.sin(at * 11) * 0.4 + 0.45) * (Math.sin(at * 1.7) > -0.6 ? 0.85 : 0.05);
};

const chat: Destination = { route: { kind: `continue`, id: `a`, why: `screen` }, title: `Suggest cleaner view detail alternatives for the settings page` };
const fresh: Destination = { route: { kind: `new`, why: `asked` }, title: undefined };
const card = (text: string, more: Partial<PendingWake> = {}): PendingWake => ({ text, to: chat, instead: fresh, until: undefined, switched: false, unsure: false, ...more });
const LONG = `Go through the checkout tests one by one and write down which of them fail on a slow machine. For each one say whether it waits on a timer or on the network, then fix the ones that wait on a timer and leave the rest alone. When that is done, run the whole suite three times in a row and tell me what is still not steady.`;
const missed = (why: NonNullable<WakeSnapshot[`missed`]>[`why`], words = ``): Partial<WakeSnapshot> => ({ missed: { why, words } });
const readying = (readiness: WakeReadiness): Partial<WakeSnapshot> => ({ readiness, held: true });

const REST: WakeSnapshot = {
    phase: `listening`,
    mode: `wake`,
    modeUntil: undefined,
    readiness: { state: `ready` },
    held: false,
    addressed: undefined,
    missed: undefined,
    pending: undefined,
    sent: undefined,
    cancelled: undefined,
    waitsForSend: false,
    news: undefined,
};

// A moment that runs out does so again and again.
const now = useNow(true, 200);
const runsOut = (span: number): number => (Math.floor(now.value / span) + 1) * span;

const shown = computed((): { readonly name: string; readonly now: Partial<WakeSnapshot> }[] => [
    { name: `called`, now: { mode: `called`, modeUntil: runsOut(CALLED_MS) } },
    { name: `hearing`, now: { addressed: { words: `fix the build and run the tests`, settled: false } } },
    { name: `writing`, now: { addressed: { words: `fix the build and run the tests again`, settled: true } } },
    { name: `waiting`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`) } },
    { name: `waiting-later`, now: { waitsForSend: true, pending: card(`How are you?`, { to: fresh, instead: chat }) } },
    { name: `adding`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`), addressed: { words: `then open a pull`, settled: false } } },
    { name: `said-send`, now: { waitsForSend: true, mode: `adding`, pending: card(`Fix the build and run the tests again.`), addressed: { words: `send it`, settled: false } } },
    { name: `going`, now: { mode: `adding`, pending: card(`Fix the build and run the tests again.`, { until: runsOut(GLANCE_MS) }) } },
    { name: `held`, now: { mode: `adding`, pending: card(`Fix the build and run the tests again.`) } },
    { name: `not-added`, now: { waitsForSend: true, pending: card(`Fix the build and run the tests again.`), ...missed(`misheard`, `the onions are in the fridge`) } },
    { name: `long`, now: { waitsForSend: true, mode: `adding`, pending: card(LONG, { instead: undefined }) } },
    { name: `sent`, now: { sent: { text: `Fix the build and run the tests again.`, to: chat, id: `a`, at: 0 } } },
    { name: `sent-new`, now: { sent: { text: `Fix the build and run the tests again.`, to: fresh, id: `a`, at: 0 } } },
    { name: `cancelled`, now: { cancelled: card(`Fix the build and run the tests again.`) } },
    { name: `following`, now: { mode: `following`, modeUntil: runsOut(FOLLOWING_MS) } },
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
