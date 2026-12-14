<!-- The one Share panel, drawn by the shell for whichever surface asked (models/share-links/shareLinkAsk.ts), hanging off
     the press that asked when there was one. Keyed by its ask, so a second Share opens on its own target rather than
     inheriting the first one's form. -->
<script setup lang="ts">
import { settleShareLink, shareLinkAsk } from "../../models/share-links/shareLinkAsk";
import ShareLinkDialog from "./ShareLinkDialog.vue";
</script>

<template>
    <ShareLinkDialog v-if="shareLinkAsk" :key="JSON.stringify(shareLinkAsk.target)" :target="shareLinkAsk.target" :anchor="shareLinkAsk.anchor" @close="settleShareLink" />
</template>
