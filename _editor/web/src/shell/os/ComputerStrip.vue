<!-- THE STRIP OVER THIS COMPUTER, on Intentic OS: the bar of the screen is Intentic Browser's wherever its reader is, and here
     it is drawn beside the browser's own window, told the same and asked the same (BrowserStrip.vue). -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from "vue";
import type { LocalBrowserHost, LocalBrowserRoster, LocalBrowserSandbox, LocalBrowserState } from "../../app/environments/localHost";
import BrowserAgents from "../../local/browser/agents/BrowserAgents.vue";
import BrowserStrip from "../../local/browser/strip/BrowserStrip.vue";

const { host } = defineProps<{ host: LocalBrowserHost }>();

const state = shallowRef<LocalBrowserState>();
const roster = shallowRef<LocalBrowserRoster>();
const agents = useTemplateRef<{ sandboxes: readonly LocalBrowserSandbox[] }>(`agents`);
const end = useTemplateRef<HTMLElement>(`end`);

let stops: readonly (() => void)[] = [];
onMounted(async () => {
    stops = [host.onState((said) => (state.value = said)), host.onRoster((list) => (roster.value = list))];
    [state.value, roster.value] = await Promise.all([host.state(), host.roster()]);
});
onBeforeUnmount(() => stops.forEach((stop) => stop()));
</script>

<template>
    <BrowserStrip computer :host="host" :state="state" :roster="roster" :sandboxes="agents?.sandboxes ?? []">
        <span ref="end" class="flex shrink-0 items-center empty:hidden">
            <BrowserAgents ref="agents" :host="host" :url="undefined" :menu="end ?? undefined" />
        </span>
    </BrowserStrip>
</template>
