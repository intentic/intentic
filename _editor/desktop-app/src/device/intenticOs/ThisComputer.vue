<script setup lang="ts">
import { Section } from "@intentic/ui";
import { usePoll } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import { onScreen } from "../../onScreen";
import { useCardInView } from "./cardInView";
import DisplayCard from "./DisplayCard.vue";
import DrivesCard from "./drives/DrivesCard.vue";
import { drives, loadDrives } from "./drives/drives";
import KeyboardCard from "./KeyboardCard.vue";
import NetworkCard from "./NetworkCard.vue";
import { displays, keyboard, loadSettings, network, sound } from "./settings";
import SoundCard from "./SoundCard.vue";

// THIS COMPUTER, on This device when it runs Intentic OS (DeviceView.vue mounts it under the This system card): the
// network, the sound, the screens, the keyboard and the drives plugged in, each a card of its own that shows once ic has
// said what it is, and none on a computer where ic says there is nothing (the screens and the keyboard on the server
// edition). What they show is read as the page opens and again every few seconds while it is on screen, since a cable
// pulled or a volume key pressed changes it from outside; the drives come from the app's own watcher as they change.

const t = useT();

/** How often what the cards show is read again while on screen: each read is a few quick `ic os` calls. */
const SETTINGS_EVERY_MS = 10_000;

// allow(product-polling): a cable pulled or a volume key pressed reaches this page by no event yet (the shell's `ic os watch` stream is not passed to pages); read only while it is on screen, and at once when it is shown again
const reading = usePoll({ everyMs: SETTINGS_EVERY_MS, visible: onScreen, check: loadSettings });
onMounted(() => {
    void loadDrives();
    reading.start();
});

// The Network and Sound cards brought into view when the app opens This computer at one (cardInView.ts): here, not in
// the cards, which the system bar's panels draw too, where there is no route.
const networkCard = ref<HTMLElement | null>(null);
const soundCard = ref<HTMLElement | null>(null);
useCardInView(`network`, networkCard);
useCardInView(`sound`, soundCard);

const shown = computed(
    () =>
        network.value !== undefined ||
        sound.value !== undefined ||
        displays.value !== undefined ||
        keyboard.value !== undefined ||
        drives.value !== undefined,
);
</script>

<template>
    <Section v-if="shown" data-this-computer :label="t(`desktop.os.thisComputer`)" :heading="2">
        <div class="flex flex-col gap-3">
            <div v-if="network" ref="networkCard"><NetworkCard /></div>
            <div v-if="sound" ref="soundCard"><SoundCard /></div>
            <DisplayCard v-if="displays && displays.outputs.length > 0" />
            <KeyboardCard v-if="keyboard" />
            <DrivesCard v-if="drives" />
        </div>
    </Section>
</template>
