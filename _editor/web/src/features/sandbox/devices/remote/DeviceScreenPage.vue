<!-- The Devices view's full-page screen (`?device=<machine>&screen=<connection>&monitor=<id>`, deviceLinks.ts
     screenRoute): which computer, which of its monitors, and the way back to its remote access, around DeviceScreen.
     The monitor picked is in the address, so a reload or a shared link opens the same one. From here the screen moves
     beside the section or into a window of its own (screenPlaces.ts), and the page goes back the same way: one picture
     of a computer on screen, one stream from it. -->
<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { remoteRoute, screenRoute, selectedKey } from "../../../../models/sandbox/devices/deviceLinks";
import { useRemoteStatus } from "../../../../models/sandbox/devices/remote/remoteApi";
import { primaryMonitor } from "../../../../models/sandbox/devices/remote/remoteOffers";
import { movesFromPage } from "../../../../models/sandbox/devices/remote/screenPlaces";
import { useDevices } from "../../../../models/sandbox/devices/useDevices";
import DeviceScreen from "../../../../parts/device-screen/DeviceScreen.vue";

const route = useRoute();
const router = useRouter();
const machineKey = computed(() => selectedKey(route.query[`device`]) ?? ``);
const connection = computed(() => selectedKey(route.query[`screen`]) ?? ``);
const { devices } = useDevices();
// The computer as its page names it; its connection's own name until the list is read.
const name = computed(() => devices.value.find((device) => device.hostId === connection.value)?.label ?? connection.value);
const status = useRemoteStatus(() => (connection.value === `` ? undefined : connection.value));
const monitors = computed(() => status.data.value?.monitors ?? []);

const monitor = computed({
    get: () => selectedKey(route.query[`monitor`]),
    set: (id) => void router.replace(screenRoute(machineKey.value, connection.value, id)),
});

const moves = movesFromPage(
    () => ({ machine: machineKey.value, device: connection.value, name: name.value, monitor: monitor.value }),
    () => monitors.value.find((each) => each.id === monitor.value) ?? primaryMonitor(monitors.value),
    () => void router.push(remoteRoute(machineKey.value)),
);
</script>

<template>
    <DeviceScreen
        v-if="connection !== ``"
        :key="connection"
        v-model:monitor="monitor"
        place="page"
        :device="connection"
        :name="name"
        :monitors="monitors"
        :screen-reason="status.data.value?.screenReason"
        :back="remoteRoute(machineKey)"
        :moves="moves"
    />
</template>
