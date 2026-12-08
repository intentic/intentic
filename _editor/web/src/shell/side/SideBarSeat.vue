<!-- Hands one side tab's body the seat in the panel's bar its own toolbar goes to (sideBar.ts), and draws the body. -->
<script setup lang="ts">
import { provide, toRef } from "vue";
import { SIDE_BAR_SEAT } from "../../workbench/side/sideBar";

const { seat } = defineProps<{
    // The seat's element id (sideBarSeatId).
    seat: string;
}>();

provide(
    SIDE_BAR_SEAT,
    toRef(() => seat),
);
</script>

<template>
    <slot />
</template>
