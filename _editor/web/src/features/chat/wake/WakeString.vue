<!-- THE STRING under the words: a hairline that is the reader's voice while they speak. Each syllable leaves its middle and
     runs out to both ends, so a glance says it is hearing you, and hearing you now. Between two voices it says the rest of
     what a line can, and is an ordinary hairline while there is nothing to say:
     - closing in from both ends (`left`): this moment is running out;
     - filling from the left (`done`): the model is on its way to the sandbox;
     - a ripple crossing it (`working`): the last words are being written down.
     Still, and the same line, where the reader asked for less motion. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useVoiceFrames, type VoiceFrame } from "./useVoiceFrames";

const { voice, live, working = false, lit = false, left, done } = defineProps<{
    /** How loud the reader's voice is, 0…1. */
    voice: () => number;
    /** The voice moves it. */
    live: boolean;
    working?: boolean;
    /** Drawn in the accent rather than as a hairline. */
    lit?: boolean;
    /** How much of the moment is left, 1 → 0. */
    left?: number | undefined;
    /** How much of the wait is over, 0 → 1. */
    done?: number | undefined;
}>();

// The box the string is drawn in: a hundred steps across, and tall enough for the loudest voice.
const ACROSS = 100;
const TALL = 36;
const MIDDLE = TALL / 2;
/** How long a syllable takes from the middle to an end. */
const RUN_MS = 420;
/** How long the working ripple takes to cross, and its size as a share of the loudest voice. */
const CROSS_MS = 1500;
const RIPPLE = 0.34;

// Three strands of the one string, so a loud voice opens it rather than only shaking it.
const STRANDS = [
    { waves: 5.5, speed: 0.009, reach: 1, class: `opacity-100` },
    { waves: 4.25, speed: -0.0067, reach: 0.72, class: `opacity-45` },
    { waves: 7, speed: 0.0115, reach: -0.5, class: `opacity-25` },
] as const;

const strands = ref<SVGPathElement[]>([]);
const REST = `M0 ${MIDDLE}H${ACROSS}`;

const crossing = (time: number, across: number): number => {
    const head = ((time % CROSS_MS) / CROSS_MS) * 1.4 - 0.2;
    return RIPPLE * Math.exp(-(((across - head) / 0.11) ** 2));
};

const draw = ({ loud, ago, time }: VoiceFrame): void => {
    const still = loud === 0 && !working;
    for (const [index, strand] of STRANDS.entries()) {
        let path = REST;
        if (!still) {
            path = `M`;
            for (let step = 0; step <= ACROSS; step += 1) {
                const across = step / ACROSS;
                // From the middle outward, rounded where the two halves meet.
                const away = (Math.hypot(across - 0.5, 0.05) - 0.05) * 2;
                // Tied at both ends, so the string always meets the card's edges at rest.
                const tied = 1 - away ** 3;
                const size = Math.min(1, ago(away * RUN_MS) * (1 - 0.35 * away) + (working ? crossing(time, across) : 0));
                const y = MIDDLE + Math.sin(across * strand.waves * 2 * Math.PI + time * strand.speed) * size * tied * strand.reach * (MIDDLE - 1.5);
                path += `${step === 0 ? `` : `L`}${step} ${y.toFixed(2)}`;
            }
        }
        strands.value[index]?.setAttribute(`d`, path);
    }
};
useVoiceFrames(() => (live ? voice() : 0), () => live || working, draw);

const shown = computed(() => {
    if (done !== undefined) {
        return `inset(0 ${(1 - done) * 100}% 0 0)`;
    }
    const closed = left === undefined ? 0 : (1 - left) * 50;
    return `inset(0 ${closed}% 0 ${closed}%)`;
});
</script>

<template>
    <div class="relative h-9" aria-hidden="true" data-wake="string">
        <span class="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-line-strong"></span>
        <svg
            class="absolute inset-0 size-full text-primary-500 transition-[clip-path,opacity] duration-100 ease-linear"
            :class="lit || live || working || left !== undefined || done !== undefined ? `opacity-100` : `opacity-0`"
            :style="{ clipPath: shown }"
            :viewBox="`0 0 ${ACROSS} ${TALL}`"
            preserveAspectRatio="none"
            fill="none"
        >
            <path
                v-for="strand in STRANDS"
                :key="strand.waves"
                ref="strands"
                :d="REST"
                :class="strand.class"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                vector-effect="non-scaling-stroke"
            />
        </svg>
    </div>
</template>
