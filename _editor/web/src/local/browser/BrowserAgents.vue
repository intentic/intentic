<!-- WHAT AGENTS MAY DO IN THIS BROWSER, site by site, and the pause that stops them all (the app's browser/agent_access.rs). At
     the end of the address bar while the page in front is on a site they may work on, and in the browser's menu always. A
     yes given on a card in a chat, for good, is kept here too, and this is where it is taken back. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Icon, SegmentedControl, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import type { LocalBrowserAgents, LocalBrowserHost } from "../../app/environments/localHost";
import { agentSites, type AgentMode, shownSite, siteOf } from "./agentSites";

const { host, url, menu } = defineProps<{
    host: LocalBrowserHost;
    // The page in front, when it is a web page.
    url: string | undefined;
    // What the card opens from where the page in front has no mark of its own.
    menu: HTMLElement | undefined;
}>();

const t = useT();
const agents = shallowRef<LocalBrowserAgents>({ paused: false, sites: {} });
const here = computed(() => siteOf(url));
const allowed = computed(() => here.value !== undefined && agents.value.sites[here.value] !== undefined);
const rows = computed(() => agentSites(agents.value, here.value));

const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
const failed = ref<string>();
const open = (): void => {
    failed.value = undefined;
    shown.value = true;
};

const MODES = computed(() => [
    { value: `off` as const, label: t(`local.browser.agentsOff`) },
    { value: `read` as const, label: t(`local.browser.agentsRead`) },
    { value: `act` as const, label: t(`local.browser.agentsAct`) },
]);
const change = async (made: Promise<void>): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const allow = (site: string, mode: AgentMode): Promise<void> => change(host.allowAgents(site, mode === `off` ? undefined : mode));

let stop: (() => void) | undefined;
onMounted(async () => {
    stop = host.onAgents((now) => (agents.value = now));
    agents.value = await host.agents();
});
onBeforeUnmount(() => stop?.());

defineExpose({ open });
</script>

<template>
    <button
        v-if="allowed"
        ref="button"
        type="button"
        :class="ui.iconButton({ round: true, on: shown }, `shrink-0`)"
        :aria-label="t(`local.browser.agents`)"
        @click="open"
    >
        <Icon name="robot" class="text-2xs" :class="agents.paused ? `text-subtle` : `text-accent`" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-80 flex-col gap-2 p-3">
            <label class="flex items-center justify-between gap-3 text-xs font-medium text-content">
                {{ t(`local.browser.agents`) }}
                <span class="flex items-center gap-2 text-2xs font-normal text-muted">
                    {{ agents.paused ? t(`local.browser.agentsPaused`) : t(`local.browser.agentsOn`) }}
                    <ToggleSwitch
                        :model-value="!agents.paused"
                        :aria-label="t(`local.browser.agents`)"
                        @update:model-value="(on: boolean) => change(host.pauseAgents(!on))"
                    />
                </span>
            </label>
            <div v-if="rows.length > 0" class="flex max-h-72 flex-col gap-1.5 overflow-y-auto" :class="agents.paused && `opacity-60`">
                <div v-for="row in rows" :key="row.site" class="flex items-center justify-between gap-3" data-agent-site>
                    <span class="min-w-0 truncate text-xs text-content" :title="row.site">{{ shownSite(row.site) }}</span>
                    <SegmentedControl
                        :model-value="row.mode"
                        size="xs"
                        class="shrink-0"
                        :options="MODES"
                        @update:model-value="(mode) => allow(row.site, mode)"
                    />
                </div>
            </div>
            <p v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</p>
        </div>
    </AnchoredOverlay>
</template>
