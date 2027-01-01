<script setup lang="ts">
import type { IntenticOsBarStatus, IntenticOsPanel } from "@intentic/sandbox-contract/schemas/intentic-os";
import { nextTick, provide, useTemplateRef, watch } from "vue";
import { loadBluetooth } from "../device/intenticOs/bluetooth";
import { loadBrightness } from "../device/intenticOs/brightness";
import { loadNetwork, loadSound, takeBarReading } from "../device/intenticOs/settings";
import BluetoothPanel from "./BluetoothPanel.vue";
import { GO_BACK } from "./goBack";
import NetworkPanel from "./NetworkPanel.vue";
import PowerPanel from "./PowerPanel.vue";
import SoundPanel from "./SoundPanel.vue";
import SystemHome from "./SystemHome.vue";
import UpdatePanel from "./UpdatePanel.vue";

/* WHAT OPENS UNDER A SIGN OF THE SYSTEM'S BAR on Intentic OS's screen (2026-12-06, the owner: "managing wired network or
   sound in the top-right corner should not open a full-screen view", a neat overlay instead): a staged update under its own,
   and under the system's its panel (SystemHome.vue), with the network, Bluetooth, where the sound plays and the ways this
   computer stops each a press behind it, in its place, and the way back. The bar is the strip of Intentic Browser (the web's
   shell/os/OsSigns.vue), which draws the overlay, as it does the clock's and the account's, and its foot; this is what stands
   in it.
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
const emit = defineEmits<{ close: []; show: [panel: IntenticOsPanel] }>();
provide(GO_BACK, () => emit(`show`, `system`));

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
const load = (): void => {
    switch (panel) {
        case `network`:
            return void loadNetwork();
        case `bluetooth`:
            return void loadBluetooth();
        case `sound`:
            return void loadSound();
        case `system`:
            void loadSound();
            return void loadBrightness();
        default:
    }
};

// The keys go to the control that has them first (the sound's slider, so the arrows turn it), else to the way back; and back
// on the first panel to the line that was pressed. No ring: the reader pressed with the pointer, and the keys only have to be
// there if they want them.
const root = useTemplateRef<HTMLElement>(`root`);
const handKeys = (from: IntenticOsPanel | undefined): void => {
    const at = panel === `system` && from !== undefined ? [`[data-goes="${from}"]`] : [`[data-panel-focus]`, `[data-panel-back]`];
    const first = at.map((selector) => root.value?.querySelector<HTMLElement>(selector)).find(Boolean);
    first?.focus({ preventScroll: true, focusVisible: false });
};
watch(
    () => panel,
    async (_now, from) => {
        load();
        await nextTick();
        handKeys(from);
    },
    { immediate: true },
);
</script>

<template>
    <section ref="root" class="flex flex-col px-2 pt-1 pb-1.5">
        <NetworkPanel v-if="panel === `network`" />
        <BluetoothPanel v-else-if="panel === `bluetooth`" />
        <SoundPanel v-else-if="panel === `sound`" />
        <PowerPanel v-else-if="panel === `power`" :status="status" @close="emit(`close`)" />
        <UpdatePanel v-else-if="panel === `update`" @close="emit(`close`)" />
        <SystemHome v-else :status="status" @show="(to) => emit(`show`, to)" />
    </section>
</template>
