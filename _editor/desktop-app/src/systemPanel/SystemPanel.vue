<script setup lang="ts">
import type { IntenticOsBarStatus, IntenticOsPanel } from "@intentic/sandbox-contract/schemas/intentic-os";
import { onMounted, useTemplateRef, watch } from "vue";
import { loadBluetooth } from "../device/intenticOs/bluetooth";
import { loadBrightness } from "../device/intenticOs/brightness";
import { loadNetwork, loadSound, takeBarReading } from "../device/intenticOs/settings";
import BatteryPanel from "./BatteryPanel.vue";
import BluetoothPanel from "./BluetoothPanel.vue";
import BrightnessPanel from "./BrightnessPanel.vue";
import NetworkPanel from "./NetworkPanel.vue";
import PowerPanel from "./PowerPanel.vue";
import SoundPanel from "./SoundPanel.vue";
import UpdatePanel from "./UpdatePanel.vue";

/* WHAT OPENS UNDER A SIGN OF THE SYSTEM'S BAR on Intentic OS's screen (2026-12-06, the owner: "managing wired network or
   sound in the top-right corner should not open a full-screen view", a neat overlay instead): the network, Bluetooth, the
   sound, the brightness, the battery, a staged update, and the ways this computer stops. The bar is the strip of Intentic
   Browser (the web's shell/os/OsSigns.vue), which draws the overlay, as it does the clock's and the account's, and the way to
   System settings at its foot; this is what stands in it.
   What System settings has too is drawn with the parts System settings draws them with, so a setting reads and changes the
   same in both places.
   (2026-12-25, the owner: "rectangular overlay, that does not match the design system". Until then each was a window of the
   app's own over the page, from when a page of the web's drew the bar and could change no setting. Where the graphics card
   could not draw a clear window, that window had square corners, no edge and no shadow.) */

const { panel, status } = defineProps<{
    panel: IntenticOsPanel;
    /** The system as the bar reads it, seconds old at most. */
    status: IntenticOsBarStatus | undefined;
}>();
const emit = defineEmits<{ close: [] }>();

// The bar's reading is drawn at once, and the setting read again behind it.
watch(
    () => status,
    (reading) => {
        if (reading !== undefined) {
            takeBarReading(reading);
        }
    },
    { immediate: true },
);
if (panel === `network`) {
    void loadNetwork();
} else if (panel === `sound`) {
    void loadSound();
} else if (panel === `bluetooth`) {
    void loadBluetooth();
} else if (panel === `brightness`) {
    void loadBrightness();
}

// The keys go to the control that has them first (the sound's slider, so the arrows turn it). No ring: the reader pressed the
// sign with the pointer, and the keys only have to be there if they want them.
const root = useTemplateRef<HTMLElement>(`root`);
onMounted(() => root.value?.querySelector<HTMLElement>(`[data-panel-focus]`)?.focus({ preventScroll: true, focusVisible: false }));
</script>

<template>
    <section ref="root" class="flex flex-col px-2 pt-1 pb-1.5">
        <NetworkPanel v-if="panel === `network`" />
        <BluetoothPanel v-else-if="panel === `bluetooth`" />
        <SoundPanel v-else-if="panel === `sound`" />
        <BrightnessPanel v-else-if="panel === `brightness`" />
        <BatteryPanel v-else-if="panel === `battery`" :status="status" />
        <PowerPanel v-else-if="panel === `power`" :status="status" @close="emit(`close`)" />
        <UpdatePanel v-else @close="emit(`close`)" />
    </section>
</template>
