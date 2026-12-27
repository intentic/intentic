<!-- What one person of a call says, and the sound of a screen they share: heard wherever the call is drawn, or is not. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { chosenSpeaker } from "../../models/calls/camChoice";
import type { CallLink } from "../../models/calls/callLink";

const { link } = defineProps<{ link: CallLink }>();
const voice = useTemplateRef<HTMLAudioElement>(`voice`);
const screen = useTemplateRef<HTMLAudioElement>(`screen`);
const both = (): HTMLAudioElement[] => [voice.value, screen.value].filter((each) => each !== null);

const play = (): void => {
    for (const each of both()) {
        // refused on a page nobody has touched yet, and played at the first touch (below).
        void each.play().catch(() => undefined);
    }
};
const sinkTo = (id: string | undefined): void => {
    for (const each of both()) {
        if (`setSinkId` in each) {
            // a speaker unplugged since it was picked: the sound stays where it is.
            void each.setSinkId(id ?? ``).catch(() => undefined);
        }
    }
};
watch(
    [voice, screen, () => link],
    () => {
        if (voice.value !== null && screen.value !== null) {
            voice.value.srcObject = link.person;
            screen.value.srcObject = link.screen;
            sinkTo(chosenSpeaker.value);
            play();
        }
    },
    { flush: `post` },
);
watch(chosenSpeaker, sinkTo);
const touched = (): void => {
    if (both().some((each) => each.paused)) {
        play();
    }
};
onMounted(() => document.addEventListener(`pointerdown`, touched));
onBeforeUnmount(() => document.removeEventListener(`pointerdown`, touched));
</script>

<template>
    <audio ref="voice" autoplay />
    <audio ref="screen" autoplay />
</template>
