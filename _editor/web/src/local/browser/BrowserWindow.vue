<!-- INTENTIC BROWSER'S OWN WINDOW: the browser and the window's three buttons, with no rail, no chat and no sandbox. -->
<script setup lang="ts">
import type { LocalBrowserHost } from "../../app/environments/localHost";
import WindowControls from "../../workbench/window/WindowControls.vue";
import LocalBrowser from "./LocalBrowser.vue";

const { host } = defineProps<{ host: LocalBrowserHost }>();
</script>

<template>
    <main id="main-content" class="h-screen overflow-hidden bg-canvas text-content"><LocalBrowser :host="host" /></main>
    <WindowControls />
</template>
