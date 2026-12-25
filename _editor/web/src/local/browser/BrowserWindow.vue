<!-- INTENTIC BROWSER'S OWN WINDOW: the browser and the window's three buttons. The person's sandboxes are on its new tab; one
     opened is a tab like any other, the hosted editor in a page of its own, which the app lays where a web page goes. -->
<script setup lang="ts">
import type { LocalBrowserHost } from "../../app/environments/localHost";
import WindowControls from "../../workbench/window/WindowControls.vue";
import LocalBrowser from "./LocalBrowser.vue";

const { host } = defineProps<{ host: LocalBrowserHost }>();
</script>

<template>
    <main id="main-content" class="h-screen overflow-hidden text-content"><LocalBrowser :host="host" sandboxes /></main>
    <WindowControls />
</template>
