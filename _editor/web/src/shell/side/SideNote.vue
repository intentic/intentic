<script setup lang="ts">
import { computed } from "vue";
import NotePage from "../../features/sandbox/agent-settings/notes/NotePage.vue";
import { NOTE_SIDE_VIEW, NoteSideInputSchema } from "../../models/notes/noteSide";
import { closeTabs, keepTab, type SideInput, sideTabId } from "../../workbench/side/sideTabs";

// A note's page beside the section: opened as a look the next press replaces, kept once something is typed into it, and
// closed when the note is deleted from it.

const { input } = defineProps<{ input: SideInput }>();

const parsed = computed(() => NoteSideInputSchema.safeParse(input).data);
const tabId = computed(() => sideTabId(NOTE_SIDE_VIEW, input));
</script>

<template>
    <NotePage v-if="parsed !== undefined" :key="parsed.path" :path="parsed.path" @edited="keepTab(tabId)" @gone="closeTabs(new Set([tabId]))" />
</template>
