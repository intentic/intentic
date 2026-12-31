<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { WakeListener } from "../../../models/voice/useWakeListener";
import type { Asks } from "../voice/voiceCards";
import { voiceSend } from "../../../models/voice/voiceSend";
import { wakeStatus } from "../../../models/voice/wakeStatus";
import { voiceOf } from "./useVoiceFrames";
import type { WakeDelivery } from "./wakeDelivery";
import { type WakeMoment, wakeMoment } from "./wakeMoment";
import WakeSurface from "./WakeSurface.vue";
import { destinationLabel, wakeLine, wakePrompt } from "./wakeWords";

// Where the exchange with the agent stands in this window: under the top bar, over whatever else is open, a dialog and its
// scrim included, so words said while one is up are still seen. It reads the listener and the delivery into one moment
// (wakeMoment.ts), hands it to the surface that draws it, and answers for what the surface cannot: the keys, the reader
// having the card in hand, and what a screen reader is told.
//
// Seated in a text area of its own (wakeSeat.ts: Home's), it is the box's own first lines, and leaves out what Home says
// beside it: whether it listens (home/room/HomeFoot.vue), and where words to the assistant went, which is its list of requests.

const t = useT();

const { listener, delivery, talking = false, asks, seated = false } = defineProps<{
    listener: Pick<
        WakeListener,
        | `enabled`
        | `phase`
        | `mode`
        | `modeUntil`
        | `modeSpan`
        | `pausedUntil`
        | `error`
        | `names`
        | `word`
        | `level`
        | `opensAt`
        | `speaking`
        | `hearing`
        | `addressed`
        | `readiness`
        | `held`
        | `missed`
        | `deafTo`
        | `micLabel`
    >;
    delivery: Pick<WakeDelivery, `pending` | `sent` | `cancelled` | `putBack` | `sendNow` | `cancel` | `switchRoute` | `edit` | `keep`>;
    /** The agent's voice is heard, and what it is asking. */
    talking?: boolean;
    asks?: Asks | undefined;
    seated?: boolean;
}>();
const emit = defineEmits<{ open: [id: string]; hush: [] }>();

const pending = computed(() => delivery.pending.value);
// Whom the words on the card were said to; without any, whom the reader is speaking to.
const word = computed(() => pending.value?.name ?? listener.word.value);
const voice = voiceOf(listener);

/* ---- news of listening itself: switched on here, or the microphone gone from under it ---- */

/** How long the reader is told so, once there is nothing left to wait for. */
const NEWS_MS = 6000;
const news = ref<`on` | `stopped`>();
let newsTimer: ReturnType<typeof setTimeout> | undefined;
const tell = (what: `on` | `stopped`): void => {
    clearTimeout(newsTimer);
    news.value = what;
};
const forgetSoon = (): void => {
    clearTimeout(newsTimer);
    newsTimer = setTimeout(() => {
        news.value = undefined;
    }, NEWS_MS);
};
watch(listener.enabled, (on) => (on ? tell(`on`) : (news.value = undefined)));
watch(
    () => listener.phase.value,
    (phase, before) => {
        if (phase === `failed` && before === `listening`) {
            tell(`stopped`);
            forgetSoon();
        }
    },
);
watch(
    () => news.value === `on` && listener.phase.value === `listening` && [`ready`, `failed`].includes(listener.readiness.value.state),
    (told) => {
        if (told) {
            forgetSoon();
        }
    },
);
// The first thing said to it is the end of the introduction.
watch(listener.addressed, (addressed) => {
    if (addressed !== undefined) {
        news.value = undefined;
    }
});

/* ---- the moment ---- */

const moment = computed(() =>
    wakeMoment({
        phase: listener.phase.value,
        mode: listener.mode.value,
        modeUntil: listener.modeUntil.value,
        modeSpan: listener.modeSpan.value,
        readiness: listener.readiness.value,
        held: listener.held.value,
        addressed: listener.addressed.value,
        missed: listener.missed.value,
        pending: delivery.pending.value,
        sent: delivery.sent.value,
        cancelled: delivery.cancelled.value,
        // Home's own list has the question, and its foot says the agent speaks.
        talking: talking && !seated,
        asks: seated ? undefined : asks,
        waitsForSend: voiceSend.value === `confirm`,
        news: seated ? undefined : news.value,
    }),
);
const saidBeside = computed(() => {
    const route = delivery.sent.value?.to.route;
    return moment.value?.kind === `blocked` || (moment.value?.kind === `sent` && route?.kind !== `new` && route?.why === `home`);
});
const drawn = computed(() => (seated && saidBeside.value ? undefined : moment.value));
// Why the last words went nowhere. Over a card it is told only of words said to that card, not of ones lost before it came up.
const missedOver = ref(false);
watch(listener.missed, (missed) => {
    missedOver.value = missed !== undefined && pending.value !== undefined;
});
const missed = computed(() => (pending.value === undefined || missedOver.value ? listener.missed.value : undefined));
const trouble = computed(() => wakeStatus(listener, Date.now())?.label);
const says = computed(() => ({
    word: word.value,
    readiness: listener.readiness.value,
    missed: missed.value?.why,
    sent: delivery.sent.value?.to,
    trouble: trouble.value,
    seconds: 0,
}));

/* ---- the reader having the card in hand, or being told that what they added went nowhere: the words wait for them ---- */

const editing = ref(false);
const pointing = ref(false);
// A card that comes up under a pointer nobody is moving is not being read: only a pointer that moves on it is.
let restsAt: string | undefined;
const pointed = (event: PointerEvent): void => {
    const at = `${event.screenX},${event.screenY}`;
    pointing.value = pointing.value || (restsAt !== undefined && restsAt !== at);
    restsAt = at;
};
const left = (): void => {
    pointing.value = false;
    restsAt = undefined;
};
watch(
    () => [pending.value === undefined, editing.value || pointing.value || missed.value !== undefined] as const,
    ([gone, inHand]) => {
        if (gone) {
            editing.value = false;
            left();
        } else {
            delivery.keep(`reader`, inHand);
        }
    },
);

/* ---- the keys ---- */

const box = ref<HTMLElement>();
const TAKES_KEYS = `input, textarea, select, button, a[href], summary, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="menu"], [role="listbox"], [role="dialog"]`;
// Where the keyboard is: in something of the page that takes keys, or free, and then Enter is the card's.
const keysTaken = ref(false);
// The box it is seated in, with nothing typed there yet: its Enter has nothing else to send.
const emptySeat = (at: Element): boolean => at instanceof HTMLTextAreaElement && at.value.trim() === `` && at.form !== null && at.form === box.value?.closest(`form`);
const readKeys = (): void => {
    const at = document.activeElement;
    keysTaken.value = at !== null && box.value?.contains(at) !== true && at.closest(TAKES_KEYS) !== null && !emptySeat(at);
};
const onKey = (event: KeyboardEvent): void => {
    if (pending.value === undefined || event.isComposing) {
        return;
    }
    const inside = event.target instanceof Node && box.value?.contains(event.target) === true;
    if (event.key === `Escape`) {
        event.preventDefault();
        event.stopPropagation();
        // One step at a time: out of the words being corrected first, then off the card.
        if (editing.value && inside && event.target instanceof HTMLElement) {
            event.target.blur();
            return;
        }
        delivery.cancel();
        return;
    }
    readKeys();
    if (event.key === `Enter` && !inside && !keysTaken.value && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        delivery.sendNow();
    }
};
// After the focus has landed: between one field and the next it is nowhere.
const moved = (): void => queueMicrotask(readKeys);
onMounted(() => {
    readKeys();
    window.addEventListener(`keydown`, onKey, { capture: true });
    window.addEventListener(`focusin`, moved);
    window.addEventListener(`focusout`, moved);
    window.addEventListener(`input`, moved);
});
onBeforeUnmount(() => {
    clearTimeout(newsTimer);
    window.removeEventListener(`keydown`, onKey, { capture: true });
    window.removeEventListener(`focusin`, moved);
    window.removeEventListener(`focusout`, moved);
    window.removeEventListener(`input`, moved);
});

/* ---- what a screen reader is told: each request once, whole, and what became of it; never the guesses ---- */

const announced = ref(``);
const stopped = (text: string): string => (/[.?!…]$/u.test(text) ? text : `${text}.`);
let told = ``;
const announce = (now: WakeMoment | undefined): void => {
    const waiting = pending.value;
    if (now === undefined) {
        announced.value = told = ``;
        return;
    }
    if (waiting !== undefined) {
        if (editing.value) {
            // Typed by the reader, who has heard it already.
            told = waiting.text;
        }
        if (now.guess === `` && now.presses === undefined && missed.value !== undefined) {
            announced.value = stopped(wakeLine(now, says.value));
            return;
        }
        if (now.guess !== `` || waiting.text === told) {
            return;
        }
        // More of a request already read out is read on its own.
        const text = waiting.text.startsWith(told) ? waiting.text.slice(told.length).trim() : waiting.text;
        told = waiting.text;
        announced.value = t(`chat.wake.announced`, { text: stopped(text), destination: destinationLabel(waiting.to) });
        return;
    }
    // Said aloud already, by the reader or to them.
    if (now.kind === `hearing` || now.kind === `writing` || now.kind === `speaking`) {
        return;
    }
    told = ``;
    announced.value = [wakePrompt(now, says.value), wakeLine(now, says.value)].flatMap((part) => (part === undefined ? [] : [stopped(part)])).join(` `);
};
watch(moment, announce);
</script>

<template>
    <div ref="box" :class="!seated && `pointer-events-none fixed inset-x-0 top-11 z-[1190] px-3`">
        <Transition
            enter-active-class="transition duration-(--motion-base) ease-smooth"
            enter-from-class="-translate-y-3 scale-[0.985] opacity-0"
            leave-active-class="transition duration-(--motion-base) ease-smooth"
            leave-to-class="-translate-y-2 opacity-0"
        >
            <WakeSurface
                v-if="drawn !== undefined"
                :class="(pending !== undefined || drawn.kind === `sent` || drawn.kind === `cancelled`) && `pointer-events-auto`"
                :moment="drawn"
                :seated="seated"
                :word="word"
                :voice="voice"
                :readiness="listener.readiness.value"
                :pending="pending"
                :sent="delivery.sent.value"
                :missed="missed"
                :trouble="trouble"
                :enter-sends="!keysTaken"
                @send="delivery.sendNow"
                @cancel="delivery.cancel"
                @switch="delivery.switchRoute"
                @put-back="delivery.putBack"
                @edit="delivery.edit"
                @editing="(on) => (editing = on)"
                @open="(id) => emit(`open`, id)"
                @hush="emit(`hush`)"
                @pointermove="pointed"
                @pointerleave="left"
            />
        </Transition>
        <p class="sr-only" role="status">{{ announced }}</p>
    </div>
</template>
