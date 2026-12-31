<script setup lang="ts">
import DuskLight from "../../../skins/DuskLight.vue";
import { TRAY } from "./view/cornerCut";

// The board's own use of the Sunset picture's light (skins/DuskLight.vue): the cards, their trays and the plates, each
// cut to the lane it scrolls in, and remembered for the ground a board is put together behind.
</script>

<template>
    <DuskLight plates=".session-card, .child-tray, .board-plate" lane="[data-lane-box]" :attribute="TRAY" />
</template>
