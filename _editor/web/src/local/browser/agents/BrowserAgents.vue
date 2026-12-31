<!-- WHAT AGENTS MAY DO IN THIS BROWSER, site by site, and the pause that stops them all (the app's browser/agent_access.rs). At
     the end of the address bar on every site, lit where they may work on it. A yes given on a card in a chat, for good, is
     kept here too, and this is where it is taken back.

     The agents of a sandbox are in a chat that is not on this computer, so what they ask is asked here: the card opens by
     itself on it, and goes once it is answered. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Icon, SegmentedControl, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { LocalBrowserAgents, LocalBrowserHost, LocalBrowserOtherAccount } from "../../../app/environments/localHost";
import type { AskAnswer } from "./agentAsks";
import { agentSites, type AgentMode, shownSite, siteOf } from "./agentSites";
import BrowserActivity from "./BrowserActivity.vue";
import BrowserAsk from "./BrowserAsk.vue";
import BrowserSandboxes from "./BrowserSandboxes.vue";
import BrowserScripts from "./BrowserScripts.vue";
import ScriptCode, { type ReadScript } from "./ScriptCode.vue";

const { host, url, account, menu } = defineProps<{
    host: LocalBrowserHost;
    // The page in front, when it is a web page, and the account it is signed in with where that is not the usual one.
    url: string | undefined;
    account?: LocalBrowserOtherAccount | undefined;
    // What the card opens from where the page in front has no mark of its own.
    menu: HTMLElement | undefined;
}>();

const t = useT();
const agents = shallowRef<LocalBrowserAgents>({ paused: false, sites: {}, sandboxes: [], asks: [], scripts: [], activity: [] });
const asks = computed(() => agents.value.asks);
const here = computed(() => siteOf(url, agents.value.sandboxes, account));
const allowed = computed(() => here.value !== undefined && agents.value.sites[here.value] !== undefined);
// The page in front is listed before it is allowed too, unless it is what is being asked about just above.
const asked = computed(() => new Set(asks.value.flatMap((ask) => (ask.kind === `site` ? [ask.site] : []))));
const rows = computed(() => agentSites(agents.value, here.value).filter(({ site }) => agents.value.sites[site] !== undefined || !asked.value.has(site)));

const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
const failed = ref<string>();
// Whether a question brought it up, rather than the reader.
let byItself = false;
const open = (): void => {
    failed.value = undefined;
    byItself = false;
    shown.value = true;
};
const openToAsk = async (): Promise<void> => {
    // The mark it hangs from comes with the first question.
    await nextTick();
    if (asks.value.length > 0 && !shown.value) {
        open();
        byItself = true;
    }
};
// Answered, or no longer asked: the page comes back. Not while a sandbox just let in is still connecting, which shows here.
watch([() => asks.value.length, () => agents.value.sandboxes], ([waiting, sandboxes]) => {
    if (byItself && waiting === 0 && !sandboxes.some(({ state }) => state === `joining` || state === `failed`)) {
        shown.value = false;
    }
});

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
const allow = (site: string, mode: AgentMode): Promise<void> => change(host.allowAgents(site, mode === `read` || mode === `act` ? mode : undefined));

const answer = (id: number, said: AskAnswer): Promise<void> => change(host.answerAgents(id, said));

// A script's code takes the card's place while it is read, and the card comes back where there is more to answer.
const reading = shallowRef<ReadScript>();
const read = (script: ReadScript): void => {
    shown.value = false;
    reading.value = script;
};
const readDone = (said?: AskAnswer): void => {
    const script = reading.value;
    reading.value = undefined;
    open();
    byItself = script !== undefined && `kind` in script;
    if (said !== undefined && script !== undefined && `kind` in script) {
        void answer(script.id, said);
    }
};
// Asked no more: its sandbox took it back, or it was answered in another window.
watch(asks, (now) => {
    const script = reading.value;
    if (script !== undefined && `kind` in script && !now.some(({ id }) => id === script.id)) {
        reading.value = undefined;
    }
});

let stops: readonly (() => void)[] = [];
onMounted(async () => {
    stops = [host.onAgents((now) => (agents.value = now)), host.onAgentsAsk(() => void openToAsk())];
    void change(host.watchAgents(true));
    agents.value = await host.agents();
    await openToAsk();
});
onBeforeUnmount(() => {
    stops.forEach((stop) => stop());
    void host.watchAgents(false).catch((error: unknown) => console.warn(`browser: the app was not told its agents are out of sight`, error));
});

// The sandboxes a tab's page can be opened in.
const sandboxes = computed(() => agents.value.sandboxes.filter(({ state }) => state === `open` || state === `connecting`));
const isOn = computed(() => !agents.value.paused);
const turn = (on: boolean): Promise<void> => change(host.pauseAgents(!on));
defineExpose({ open, sandboxes, isOn, turn });
</script>

<template>
    <button
        v-if="here !== undefined || asks.length > 0"
        ref="button"
        type="button"
        :class="ui.iconButton({ round: true, on: shown }, `relative shrink-0`)"
        :aria-label="t(`local.browser.agents`)"
        :aria-expanded="shown"
        v-tooltip.bottom="shown ? undefined : t(`local.browser.agents`)"
        @click="shown ? (shown = false) : open()"
    >
        <Icon name="robot" class="text-2xs" :class="agents.paused ? `text-subtle` : allowed ? `text-link` : ``" />
        <span v-if="asks.length > 0" :class="ui.dot({ tone: `warning` }, `absolute top-0.5 right-0.5`)" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-80 flex-col gap-2 p-3" data-agents>
            <label class="flex items-center justify-between gap-3 text-xs font-medium text-content">
                {{ t(`local.browser.agents`) }}
                <span class="flex items-center gap-2 text-2xs font-normal text-muted">
                    {{ agents.paused ? t(`local.browser.agentsPaused`) : t(`local.browser.agentsOn`) }}
                    <ToggleSwitch :model-value="isOn" :aria-label="t(`local.browser.agents`)" @update:model-value="turn" />
                </span>
            </label>
            <div v-if="asks.length > 0" class="flex max-h-96 flex-col gap-3 overflow-y-auto border-t border-line pt-2">
                <BrowserAsk
                    v-for="ask in asks"
                    :key="ask.id"
                    :ask="ask"
                    @answer="(said) => answer(ask.id, said)"
                    @read="ask.kind === `script` && read(ask)"
                />
            </div>
            <div
                v-if="rows.length > 0"
                class="flex max-h-72 flex-col gap-1.5 overflow-y-auto"
                :class="[agents.paused && `opacity-60`, asks.length > 0 && `border-t border-line pt-2`]"
            >
                <div v-for="row in rows" :key="row.site" class="flex items-center justify-between gap-3" data-agent-site>
                    <span class="min-w-0 truncate text-xs text-content" :title="shownSite(row.site)">{{ shownSite(row.site) }}</span>
                    <SegmentedControl
                        :model-value="row.mode"
                        size="xs"
                        class="shrink-0"
                        :options="MODES"
                        @update:model-value="(mode) => allow(row.site, mode)"
                    />
                </div>
            </div>
            <div v-if="agents.scripts.length > 0" class="max-h-48 overflow-y-auto border-t border-line pt-2" :class="agents.paused && `opacity-60`">
                <BrowserScripts
                    :scripts="agents.scripts"
                    @read="read"
                    @turn="(id, on) => change(host.turnScript(id, on))"
                    @remove="(id) => change(host.removeScript(id))"
                />
            </div>
            <div class="flex flex-col border-t border-line pt-2">
                <BrowserSandboxes
                    :sandboxes="agents.sandboxes"
                    @connect="change(host.connectSandbox())"
                    @disconnect="(sandbox) => change(host.disconnectSandbox(sandbox))"
                />
            </div>
            <div v-if="agents.activity.length > 0" class="flex flex-col border-t border-line pt-2">
                <BrowserActivity :activity="agents.activity" @clear="change(host.clearAgentActivity())" />
            </div>
            <p v-if="failed" class="text-2xs text-danger" role="alert">{{ failed }}</p>
        </div>
    </AnchoredOverlay>
    <ScriptCode v-if="reading" :key="reading.id" :host="host" :script="reading" @done="readDone()" @answer="readDone" />
</template>
