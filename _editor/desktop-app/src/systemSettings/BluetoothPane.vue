<script setup lang="ts">
import { RowGroup, RowNote } from "@intentic/ui";
import BluetoothDevices from "../device/intenticOs/BluetoothDevices.vue";

// BLUETOOTH: what the bar's panel draws, with room for all of it.
</script>

<template>
    <RowGroup>
        <RowNote variant="block"><BluetoothDevices roomy /></RowNote>
    </RowGroup>
</template>
