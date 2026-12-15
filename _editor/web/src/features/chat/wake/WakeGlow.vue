<!-- THE WINDOW'S EDGE, LIT WHILE THE AGENT HEARS THE READER BY NAME: from the moment a running guess catches "Leon" (or the
     name alone was said and it waits for the request) until the words are handed on, the edge of the window glows in the
     accent and breathes with the voice it hears. It is the one signal that reads from across the room and from the corner
     of an eye, where the card at the top (WakeCard.vue) needs a look; someone else talking lights nothing but the rail's
     small dot. Still, at an even glow, where the reader asked for less motion. -->
<script setup lang="ts">
import { useMotion } from "@intentic/ui";
import { computed } from "vue";
import type { WakeListener } from "../../../models/voice/useWakeListener";
import { meterShare } from "../../../models/voice/voiceAudio";

const props = defineProps<{ listener: WakeListener }>();

const { reduced } = useMotion();

const lit = computed(
    () => props.listener.phase.value === `listening` && (props.listener.addressed.value !== undefined || props.listener.mode.value === `called`),
);

// The voice as a share of the meter, read only while lit: the level moves with every frame the microphone hears.
const voice = computed(() => (reduced.value ? 0.35 : meterShare(props.listener.level.value)));

const ACCENT = `var(--color-primary-500)`;
const glow = computed(() => {
    const blur = Math.round(22 + voice.value * 44);
    const spread = (1 + voice.value * 6).toFixed(1);
    return {
        boxShadow: `inset 0 0 ${blur}px ${spread}px color-mix(in srgb, ${ACCENT} 50%, transparent), inset 0 0 0 1.5px color-mix(in srgb, ${ACCENT} 80%, transparent)`,
        background: `radial-gradient(80% 45% at 50% -6%, color-mix(in srgb, ${ACCENT} 14%, transparent), transparent 70%)`,
    };
});
</script>

<template>
    <Transition
        enter-active-class="transition-opacity duration-300 ease-out"
        enter-from-class="opacity-0"
        leave-active-class="transition-opacity duration-500 ease-in"
        leave-to-class="opacity-0"
    >
        <div
            v-if="lit"
            class="pointer-events-none fixed inset-0 z-50 transition-shadow duration-100 ease-linear"
            :style="glow"
            aria-hidden="true"
            data-wake="glow"
        ></div>
    </Transition>
</template>
