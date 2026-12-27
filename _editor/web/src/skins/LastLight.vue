<!-- The light the board was last seen in, over a ground that stands in for the board: what it is put together behind
     (BoardCover.vue) and the gate of a sandbox still answering (SandboxConnecting.vue). Without it the evening went out and
     came on again between two boards. As it was when the ground went up: the board under it is lit anew, and the two cross
     as the ground lifts. -->
<script setup lang="ts">
import { lastLight, lightStyle } from "./lastLight";

const light = lastLight.value;
</script>

<template>
    <div v-if="light" class="board-light" :style="lightStyle(light)" />
</template>
