<!-- WHAT THIS SANDBOX MAY SENSE ON A COMPUTER, on its page under its remote access: its sound (sound/DeviceSound.vue), then
     its cameras and their watching sessions (camera/DeviceCamera.vue). Each section is there only where the sandbox serves
     it, and each says, per source or camera, whether the computer's card lets the sandbox hear or see it. -->
<script setup lang="ts">
import type { MachineRow } from "../../../models/sandbox/devices/deviceRows";
import DeviceCamera from "./camera/DeviceCamera.vue";
import DeviceSound from "./sound/DeviceSound.vue";

const { machine } = defineProps<{ machine: MachineRow }>();
</script>

<template>
    <DeviceSound :machine="machine" />
    <DeviceCamera :machine="machine" />
</template>
