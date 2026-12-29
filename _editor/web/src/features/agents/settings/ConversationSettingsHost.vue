<!-- The one dialog of a conversation's settings, drawn by the shell for whichever menu asked (models/fleet/presses/conversationSettings.ts). -->
<script setup lang="ts">
import { conversationSettingsAsk } from "../../../models/fleet/presses/conversationSettings";
import ConversationSettingsDialog from "./ConversationSettingsDialog.vue";
</script>

<template>
    <ConversationSettingsDialog v-if="conversationSettingsAsk" :key="conversationSettingsAsk.id" :ask="conversationSettingsAsk" />
</template>
