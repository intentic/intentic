<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import BluetoothDevices from "../device/intenticOs/BluetoothDevices.vue";
import PanelHead from "./PanelHead.vue";

// BLUETOOTH, behind the system's panel: what System settings draws too, its switch beside the name.

const t = useT();
</script>

<template>
    <BluetoothDevices>
        <template #title><PanelHead back class="min-w-0 flex-1" :title="t(`desktop.os.bluetooth.title`)" /></template>
    </BluetoothDevices>
</template>
