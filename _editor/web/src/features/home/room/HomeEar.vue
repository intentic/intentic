<!-- THE TEXT AREA LISTENS. While this device waits for the assistant's name, a line runs along the head of the box and moves with
     what the microphone hears, newest in the middle; quiet, it lies flat; not listening, it is not there. Said by name, the
     words are written into the box itself (the wake card, seated here: chat/wake/wakeSeat.ts). -->
<script setup lang="ts">
import { useMotion } from "@intentic/ui";
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watch } from "vue";
import { useWakeListener } from "../../../models/voice/useWakeListener";
import { meterShare } from "../../../models/voice/voiceAudio";
import { seatWake } from "../../chat/wake/wakeSeat";

const listener = useWakeListener();
const { reduced } = useMotion();

const seat = useTemplateRef<HTMLElement>(`seat`);
seatWake(() => seat.value ?? undefined);

const hears = computed(() => listener.phase.value === `listening`);
const addressed = computed(() => listener.addressed.value !== undefined || listener.mode.value === `called`);
const voice = computed(() => hears.value && !reduced.value && (listener.speaking.value || addressed.value));

// Half the line, from its middle out: each sample moves one place toward the edge as the next is heard.
const REACH = 40;
const HEIGHT = 16;
/** The line moves on every third frame of a 60 Hz screen: at each one it would run past before the eye has it. */
const SAMPLE_MS = 50;
const flat = (): readonly number[] => Array.from({ length: REACH }, () => 0);
const heard = shallowRef(flat());
let frame: number | undefined;
let drawnAt = 0;
const rest = (): void => {
    if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
    }
};
// Drawn only while there is a voice to draw, and until what it left has run off the ends.
const step = (at: number): void => {
    frame = requestAnimationFrame(step);
    if (at - drawnAt < SAMPLE_MS) {
        return;
    }
    drawnAt = at;
    heard.value = [voice.value ? meterShare(listener.level.value) : 0, ...heard.value.slice(0, REACH - 1)];
    if (!voice.value && heard.value.every((share) => share === 0)) {
        rest();
    }
};
watch(
    voice,
    (speaks) => {
        if (speaks && frame === undefined) {
            frame = requestAnimationFrame(step);
        }
    },
    { immediate: true },
);
watch(hears, (on) => {
    if (!on) {
        rest();
        heard.value = flat();
    }
});
onBeforeUnmount(rest);

// One stroke per sample, mirrored about the middle, standing on the box's own edge and lower toward the ends.
const strokes = computed(() =>
    heard.value
        .flatMap((share, at) => {
            const top = (HEIGHT - 2 - share * (HEIGHT - 3) * (1 - at / (REACH * 1.15))).toFixed(1);
            const upright = (x: number): string => `M${x} ${HEIGHT - 0.5}V${top}`;
            return at === 0 ? [upright(REACH)] : [upright(REACH - at), upright(REACH + at)];
        })
        .join(``),
);
</script>

<template>
    <svg
        v-if="hears"
        :viewBox="`0 0 ${REACH * 2} ${HEIGHT}`"
        preserveAspectRatio="none"
        class="pointer-events-none absolute inset-x-6 bottom-full h-4 w-[calc(100%-3rem)] overflow-visible transition-colors duration-300"
        :class="addressed ? 'text-primary-500' : 'text-primary-500/60'"
        aria-hidden="true"
        data-home-ear
    >
        <path :d="strokes" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </svg>
    <div ref="seat" class="contents"></div>
</template>
