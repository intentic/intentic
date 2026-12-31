<!-- The one question about undoing landed work, drawn by the shell for whichever menu asked (models/fleet/presses/undoLanded.ts). -->
<script setup lang="ts">
import { undoLandedAsk } from "../../../models/fleet/presses/undoLanded";
import UndoLandedDialog from "./UndoLandedDialog.vue";
</script>

<template>
    <UndoLandedDialog v-if="undoLandedAsk" :key="undoLandedAsk.id" :ask="undoLandedAsk" />
</template>
