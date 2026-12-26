<!-- THE WINDOW ITSELF LISTENING: while the agent hears the reader by name, the window's edge is lit in the accent and swells
     with their voice, brightest over the words (WakeSurface.vue). It is the one signal that reads from across the room and
     from the corner of an eye; someone else talking lights nothing but the rail's small dot. Two fixed sheets of light whose
     strength follows the voice, never their shape, so a window full of work is not painted again for every syllable.
     Still, at an even strength, where the reader asked for less motion. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import type { WakeListener } from "../../../models/voice/useWakeListener";
import { useVoiceFrames, voiceOf } from "./useVoiceFrames";

const { listener } = defineProps<{ listener: Pick<WakeListener, `phase` | `mode` | `addressed` | `level` | `opensAt`> }>();

const lit = computed(() => listener.phase.value === `listening` && (listener.addressed.value !== undefined || listener.mode.value === `called`));

const swell = ref<HTMLElement>();
useVoiceFrames(
    voiceOf(listener),
    () => lit.value,
    ({ loud }) => swell.value?.style.setProperty(`opacity`, String(0.2 + loud * 0.8)),
);
</script>

<template>
    <Transition
        enter-active-class="transition-opacity duration-300 ease-out"
        enter-from-class="opacity-0"
        leave-active-class="transition-opacity duration-500 ease-in"
        leave-to-class="opacity-0"
    >
        <div v-if="lit" class="pointer-events-none fixed inset-0 z-[1180]" aria-hidden="true" data-wake="glow">
            <div class="absolute inset-0 shadow-[inset_0_0_1.75rem_0_color-mix(in_srgb,var(--color-primary-500)_38%,transparent),inset_0_0_0_1.5px_color-mix(in_srgb,var(--color-primary-500)_70%,transparent)]"></div>
            <div
                ref="swell"
                class="absolute inset-0 bg-[radial-gradient(70%_38%_at_50%_0%,color-mix(in_srgb,var(--color-primary-500)_26%,transparent),transparent)] opacity-20 shadow-[inset_0_0_5rem_0.5rem_color-mix(in_srgb,var(--color-primary-500)_46%,transparent)] will-change-[opacity]"
            ></div>
        </div>
    </Transition>
</template>
