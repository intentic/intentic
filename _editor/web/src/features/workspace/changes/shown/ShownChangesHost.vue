<!-- The one set of changed files read over another page (models/workspace/changes/shownChanges.ts), keyed by what changed, so
     another change's opens on its own first file. -->
<script setup lang="ts">
import { hideChanges, shownChanges } from "../../../../models/workspace/changes/shownChanges";
import ShownChangesDialog from "./ShownChangesDialog.vue";
</script>

<template>
    <ShownChangesDialog v-if="shownChanges" :key="`${shownChanges.key}:${shownChanges.scope}`" :changes="shownChanges" @gone="hideChanges" />
</template>
