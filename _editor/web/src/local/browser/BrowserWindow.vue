<!-- INTENTIC BROWSER'S OWN WINDOW: the browser, the person's sandboxes at the left end of its strip, and the window's three
     buttons. A sandbox opened there is the hosted editor in a page of its own, which the app lays where a web page goes. -->
<script setup lang="ts">
import type { LocalBrowserHost } from "../../app/environments/localHost";
import WindowControls from "../../workbench/window/WindowControls.vue";
import LocalBrowser from "./LocalBrowser.vue";

const { host } = defineProps<{ host: LocalBrowserHost }>();
</script>

<template>
    <main id="main-content" class="h-screen overflow-hidden bg-canvas text-content"><LocalBrowser :host="host" sandboxes /></main>
    <WindowControls />
</template>
