<!-- The one "Send to…" panel, drawn by the shell for whichever surface asked (models/send-to/sendToAsk.ts). Keyed by its
     ask, so another file's opens on its own places. -->
<script setup lang="ts">
import { sendToAsk } from "../../models/send-to/sendToAsk";
import SendToPanel from "./SendToPanel.vue";
</script>

<template>
    <SendToPanel v-if="sendToAsk" :key="JSON.stringify(sendToAsk.items)" :ask="sendToAsk" />
</template>
