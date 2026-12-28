<!-- TERMINAL ON THIS COMPUTER: the person's own shells, in the window's folder, drawn by a sandbox's own terminal panel as the
     whole page. A link pressed in one opens in the browser beside it, on this computer too. -->
<script setup lang="ts">
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { useRouter } from "vue-router";
import { type LocalBrowserHost, localHost, type LocalTerminalsHost } from "../../app/environments/localHost";
import TerminalPanel from "../../features/terminal/TerminalPanel.vue";
import { localTerminalSource } from "./localTerminalSource";

const { host, browser } = defineProps<{ host: LocalTerminalsHost; browser?: LocalBrowserHost | undefined }>();

const router = useRouter();
const openLink = async (url: string): Promise<void> => {
    if (browser === undefined) {
        window.open(url, `_blank`, `noopener`);
        return;
    }
    await browser.act({ do: `open`, url });
    // On Intentic OS the browser is the screen, and a tab of it the way there (router/localRoutes.ts `osRoutes`).
    if (localHost().tab === undefined) {
        await router.push(localPath(`browser`));
    }
};
const source = localTerminalSource(host, (url) => void openLink(url));
</script>

<template>
    <TerminalPanel :source="source" :resizable="false" :poppable="false" :dismissable="false" storage-key="computer" class="border-t-0" />
</template>
