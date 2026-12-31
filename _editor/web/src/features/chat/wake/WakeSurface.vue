<!-- TALKING TO THE AGENT, DRAWN: one surface from the first word caught to the last one sent, which changes in place rather
     than being swapped for the next. Four things on it, always in this order, each only while it has something to say:
     - a quiet line: who hears, and what is happening or what may be said now;
     - the words, large (WakeSpoken.vue), or in their place what to say, or what the agent asks and what may be picked;
     - the string (WakeString.vue): the voice, the time left, the wait;
     - where the words are bound and what sends them, once they are written down. The buttons are named with the words that
       press them by voice, and light while one is said.
     It draws the moment it is handed (wakeMoment.ts) and holds none of its own; WakeCard.vue places it.
     Seated in Home's text area (wakeSeat.ts) it is that box's first lines: no card of its own, no place to pick, since what
     is said there is the assistant's unless another role was called, and no voice on the string, which runs along the head of
     the box (HomeEar.vue). -->
<script setup lang="ts">
import { Button, Icon, SegmentedControl } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { MissedWake, WakeReadiness } from "../../../models/voice/useWakeListener";
import ModelRun from "../../../parts/providers/ModelRun.vue";
import { useVoiceFrames } from "./useVoiceFrames";
import type { PendingWake, SentWake } from "./wakeDelivery";
import type { WakeMoment } from "./wakeMoment";
import WakeSpoken from "./WakeSpoken.vue";
import WakeString from "./WakeString.vue";
import { placeLabel, wakeLine, wakePrompt } from "./wakeWords";

const { moment, word, voice, readiness, pending, sent, missed, trouble, enterSends = false, seated = false } = defineProps<{
    moment: WakeMoment;
    /** The name it was said to. */
    word: string;
    voice: () => number;
    readiness: WakeReadiness;
    pending?: PendingWake | undefined;
    sent?: SentWake | undefined;
    missed?: MissedWake | undefined;
    /** What stopped it listening, when that is the moment. */
    trouble?: string | undefined;
    /** Enter would send right now: nothing the reader is typing in would take it. */
    enterSends?: boolean;
    /** It stands in a text area rather than on a card of its own. */
    seated?: boolean;
}>();
const emit = defineEmits<{ send: []; cancel: []; switch: []; edit: [text: string]; editing: [on: boolean]; open: [id: string]; putBack: []; hush: [] }>();

const t = useT();

// Ticks only while a moment runs out: the listener is mounted for the window's whole life.
const now = useNow(() => moment.until !== undefined, 100);
const remaining = computed(() => (moment.until === undefined ? undefined : Math.max(0, moment.until - now.value)));
const left = computed(() => (remaining.value === undefined || moment.span === undefined ? undefined : Math.min(1, remaining.value / moment.span)));

const says = computed(() => ({ word, readiness, missed: missed?.why, sent: sent?.to, trouble, seconds: Math.ceil((remaining.value ?? 0) / 1000) }));
const line = computed(() => wakeLine(moment, says.value));
const prompt = computed(() => wakePrompt(moment, says.value));

const NOTES: ReadonlySet<WakeMoment[`kind`]> = new Set([`blocked`, `stopped`, `warming`, `ready`]);
// A note about listening itself is small; words said to the agent take the room they need.
const small = computed(() => NOTES.has(moment.kind) || (moment.kind === `missed` && moment.written === ``));
const over = computed(() => [`sent`, `missed`, `cancelled`].includes(moment.kind));
// The agent's words rather than the reader's.
const asks = computed(() => (moment.kind === `speaking` || moment.kind === `following`) && moment.written !== ``);
const worded = computed(() => moment.written !== `` || moment.guess !== `` || prompt.value !== undefined);

const working = computed(() => moment.kind === `writing` || moment.kind === `speaking` || (moment.kind === `warming` && readiness.state !== `failed` && done.value === undefined));
const done = computed(() => (moment.kind === `warming` && readiness.state === `downloading` ? readiness.share : undefined));

// Where the words may go, the conversation first and a new session after it, whichever is picked: a press or a word moves
// the pick, never the places.
const places = computed(() =>
    pending === undefined
        ? []
        : [pending.to, ...(pending.instead === undefined ? [] : [pending.instead])]
              .toSorted((a, b) => Number(a.route.kind === `new`) - Number(b.route.kind === `new`))
              .map((to) => ({ value: to.route.kind === `new` ? `new` : `chat`, ...placeLabel(to) })),
);
const place = computed({
    get: () => (pending?.to.route.kind === `new` ? `new` : `chat`),
    set: (picked: string) => {
        if (picked !== place.value) {
            emit(`switch`);
        }
    },
});
const sendsItself = computed(() => moment.kind === `going`);
// The button being said ("send it") answers as it would to a press.
const SAID = `ring-2 ring-primary-500 ring-offset-2 ring-offset-card`;

// A line with nothing to say is not drawn: it parts the words from the buttons, or it moves.
const strung = computed(() => (!seated && (pending !== undefined || moment.open)) || working.value || left.value !== undefined || done.value !== undefined);

// It grows and shrinks to what it holds rather than jumping there: a request's next line, the buttons once it is written down.
const inner = ref<HTMLElement>();
const height = ref<number>();
const sizes =
    typeof ResizeObserver === `undefined`
        ? undefined
        : new ResizeObserver(([entry]) => {
              height.value = entry?.borderBoxSize[0]?.blockSize;
          });
onMounted(() => {
    if (inner.value !== undefined) {
        sizes?.observe(inner.value);
    }
});
onBeforeUnmount(() => sizes?.disconnect());

// The light it stands in, which swells with the voice.
const halo = ref<HTMLElement>();
useVoiceFrames(
    () => voice(),
    () => moment.lit,
    ({ loud }) => halo.value?.style.setProperty(`opacity`, String(0.35 + loud * 0.65)),
);
</script>

<template>
    <section
        class="relative mx-auto w-full transition-[max-width] duration-(--motion-base) ease-smooth"
        :class="!seated && (small ? `max-w-md` : `max-w-2xl`)"
        :aria-label="t(`chat.wake.label`, { word })"
        :data-wake="moment.kind"
    >
        <div v-if="!seated" class="absolute inset-0 rounded-2xl transition-opacity duration-300" :class="moment.lit ? `opacity-100` : `opacity-0`">
            <div ref="halo" class="size-full rounded-2xl shadow-[0_0_3.5rem_-0.25rem_var(--color-primary-500)]"></div>
        </div>
        <div
            class="relative overflow-hidden rounded-2xl transition-[height,border-color] duration-(--motion-base) ease-smooth"
            :class="
                !seated && [
                    `border bg-(--ui-anchored-fill,var(--color-card)) bg-(image:--ui-face) shadow-[var(--ui-lip),var(--ui-drop-lg)]`,
                    moment.lit ? `border-primary-500/55` : `border-line-strong`,
                ]
            "
            :style="height === undefined ? undefined : { height: seated ? `${height}px` : `calc(${height}px + 2px)` }"
        >
            <div ref="inner" class="flex flex-col" :class="seated ? `px-4 pt-2` : `px-5 pt-3.5`">
                <p class="flex min-h-7 items-center gap-2 text-sm" :class="sendsItself || (pending !== undefined && missed !== undefined) ? `text-content` : `text-muted`" :aria-hidden="over ? undefined : `true`">
                    <Icon v-if="moment.kind === `sent`" name="check" class="shrink-0 text-success" />
                    <span v-else-if="!over" class="shrink-0 font-semibold text-accent">{{ word }}</span>
                    <span class="min-w-0 truncate tabular-nums">{{ line }}</span>
                    <Button v-if="moment.kind === `sent` && sent !== undefined" size="small" tier="quiet" class="-mr-2 ml-auto shrink-0" @click="emit(`open`, sent.id)">{{
                        t(`chat.wake.open`)
                    }}</Button>
                    <Button v-else-if="moment.kind === `cancelled`" size="small" tier="quiet" class="-mr-2 ml-auto shrink-0" @click="emit(`putBack`)">{{
                        t(`chat.wake.putBack`)
                    }}</Button>
                    <Button v-else-if="moment.kind === `speaking`" size="small" tier="quiet" class="pointer-events-auto -mr-2 ml-auto shrink-0" @click="emit(`hush`)">{{
                        t(`chat.wake.stop`)
                    }}</Button>
                </p>
                <WakeSpoken
                    v-if="worded"
                    :written="moment.written"
                    :guess="moment.guess"
                    :prompt="prompt"
                    :caret="moment.open && !asks"
                    :editable="pending !== undefined"
                    :quiet="over"
                    :small="small || seated || asks"
                    @edit="(text) => emit(`edit`, text)"
                    @editing="(on) => emit(`editing`, on)"
                    @send="emit(`send`)"
                />
                <ol v-if="moment.options.length > 0" class="flex flex-wrap gap-x-5 gap-y-1 pt-1.5 text-sm text-muted">
                    <li v-for="(option, index) in moment.options" :key="option" class="min-w-0"><span class="text-subtle tabular-nums">{{ index + 1 }}</span> {{ option }}</li>
                </ol>
                <WakeString
                    v-if="strung"
                    :class="seated ? `-mx-4` : `-mx-5`"
                    :voice="voice"
                    :live="moment.open && !seated"
                    :working="working"
                    :lit="moment.lit"
                    :left="left"
                    :done="done"
                />
                <div v-else :class="seated ? `h-2` : `h-4`"></div>
                <div v-if="pending !== undefined" class="flex flex-wrap items-center gap-x-3 gap-y-2 pb-3.5">
                    <SegmentedControl v-if="!seated || pending.instead !== undefined" v-model="place" wrap :options="places" :aria-label="t(`chat.wake.toLabel`)" class="-ml-2.5 [&>button]:py-1 [&>button]:text-xs" />
                    <ModelRun v-if="pending.to.runs !== undefined" :pin="pending.to.runs" mark class="text-xs text-muted" />
                    <div class="ml-auto flex items-center gap-2">
                        <Button size="small" thumb tier="quiet" :class="moment.presses === `cancel` && SAID" @click="emit(`cancel`)"
                            >{{ t(`chat.wake.cancel`) }}<kbd class="ui-keycap pointer-coarse:hidden">Esc</kbd></Button
                        >
                        <Button size="small" thumb :tier="sendsItself ? `boring` : `accent`" :class="moment.presses === `send` && SAID" @click="emit(`send`)"
                            >{{ sendsItself ? t(`chat.wake.sendNow`) : t(`chat.wake.send`) }}<kbd v-if="enterSends" class="ui-keycap pointer-coarse:hidden">↵</kbd></Button
                        >
                    </div>
                </div>
            </div>
        </div>
    </section>
</template>
