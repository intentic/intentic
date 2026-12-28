<!-- A NEW TAB: the wallpaper, and on it what the person can open. On Intentic OS it is the desktop, and what a person sees first
     once they have signed in: this PC (ThisPc.vue). Then the apps of the sandboxes they pinned, their sandboxes, every one
     of them since the strip shows only what is open (pressed, one takes this tab), and the sites this browser goes to most.
     The address bar above has the keyboard, and finds the same sandboxes by name. The picture is the one Intentic OS's screen has (skins/wallpapers.css `.os-desktop`). -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { onOsScreen } from "../../../app/environments/osScreen";
import { plateRowsWidth } from "../../../components/rail/plateRows";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import { frequentSites } from "../localTabs";
import { chatPath, sandboxPath } from "../sandboxPaths";
import NoSandboxes from "./NoSandboxes.vue";
import PinnedApps from "./PinnedApps.vue";
import SandboxTile from "./SandboxTile.vue";
import SitesOnTab from "./SitesOnTab.vue";
import { appBands, likeOf, ownOf } from "./tabApps";
import { sitesOnTab } from "./tabSites";
import ThisPc from "./ThisPc.vue";

const { roster } = defineProps<{
    /** None beside a rail that holds the sandboxes itself, and until it is known. */
    roster: LocalBrowserRoster | undefined;
}>();
const emit = defineEmits<{
    open: [url: string, newTab: boolean];
    /** A page of the editor's: a sandbox, an app in one, the way to another, or the sign-in. */
    go: [path: string];
    /** A sandbox at the strip's start on every computer the person signs in on, or no longer. */
    pin: [sandbox: string, on: boolean];
    passwords: [];
}>();

const t = useT();
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
onMounted(() => void refresh());
const isDesktop = onOsScreen();
const sites = computed(() => sitesOnTab(frequentSites(history.value.entries), isDesktop));
// The web before the sandboxes for a person with none of their own making; whoever has others comes for those.
const isWebFirst = computed(() => isDesktop && boxes.value.every((box) => box.own === true));
const boxes = computed(() => roster?.sandboxes ?? []);
const bands = computed(() => appBands(boxes.value));
const own = computed(() => ownOf(boxes.value));
const ownThere = computed(() => (own.value?.making === undefined ? own.value : undefined));
const ownBand = computed(() => bands.value.find((band) => band.box === own.value));
const otherBands = computed(() => bands.value.filter((band) => band.box !== own.value));
// At a PC nobody is signed in to, that is the first thing to do.
const leads = computed(() => isDesktop && roster?.signedIn === false);
// Whom to ask: this PC's own where there is one, else the first in their order.
const askable = computed(() => (isDesktop ? (ownThere.value ?? tiles.value[0]?.box) : undefined));
// One that cannot be opened yet has its place above, and keeps its number here: Alt+1–9 counts the whole list.
const tiles = computed(() => boxes.value.map((box, index) => ({ box, index })).filter(({ box }) => box.making === undefined));
const width = computed(() => plateRowsWidth(tiles.value.length));
</script>

<template>
    <div class="os-desktop new-tab absolute inset-0 overflow-y-auto">
        <div class="mx-auto flex min-h-full w-full max-w-4xl flex-col justify-center px-6" :class="isDesktop ? `gap-8 py-6` : `gap-10 py-10`">
            <NoSandboxes v-if="leads" :signed-in="false" @go="(path) => emit(`go`, path)" />
            <ThisPc
                v-if="isDesktop"
                :box="own"
                :band="ownBand"
                :like="likeOf(boxes)"
                :others="boxes.length > 1"
                :downloads="roster?.downloads"
                @go="(path) => emit(`go`, path)"
                @open="(url, newTab) => emit(`open`, url, newTab)"
                @passwords="emit(`passwords`)"
            />
            <PinnedApps v-for="band in otherBands" :key="band.box.id" :band="band" :copies-to="ownThere" @go="(path) => emit(`go`, path)" />
            <SitesOnTab v-if="isWebFirst" :sites="sites" @open="(url, newTab) => emit(`open`, url, newTab)" />
            <NoSandboxes v-if="roster && boxes.length === 0 && !leads" :signed-in="roster.signedIn" @go="(path) => emit(`go`, path)" />
            <section v-if="boxes.length > 0" class="flex flex-col items-center gap-4" :aria-label="t(`shared.sandboxes`)">
                <div v-if="tiles.length > 0" class="flex max-w-full flex-wrap justify-center gap-y-3" :style="{ width }">
                    <SandboxTile
                        v-for="{ box, index } in tiles"
                        :key="box.id"
                        class="mx-1"
                        :box="box"
                        :index="index"
                        @open="emit(`go`, sandboxPath(box.id))"
                        @pin="(on) => emit(`pin`, box.id, on)"
                    />
                </div>
                <!-- Not to somebody whose first one is on its way. -->
                <div v-if="tiles.length > 0 || own?.making?.failed" class="flex flex-wrap justify-center gap-2">
                    <Button size="small" tier="boring" :label="t(`sandbox.words.addSandbox`)" @click="emit(`go`, ADD_SANDBOX_PATH)">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <Button
                        v-if="askable"
                        size="small"
                        tier="boring"
                        :label="t(`local.browser.newTab.askAgent`)"
                        @click="emit(`go`, chatPath(askable.id))"
                    >
                        <template #icon><Icon name="robot" /></template>
                    </Button>
                </div>
            </section>
            <SitesOnTab v-if="!isWebFirst && sites.length > 0" :sites="sites" @open="(url, newTab) => emit(`open`, url, newTab)" />
        </div>
    </div>
</template>

<style scoped>
/* Words standing on the picture carry a halo of the scheme's own ground, and each is a step up in ink, as a lane's are on
   the board (skins/wallpapers.css, skins/sunset.css `.lane-words`). A glyph on a plate of its own keeps its ink. */
.new-tab {
    --color-muted: var(--role-content);
    text-shadow: var(--wallpaper-ink-shadow, none);
}

.new-tab :deep(.bg-card) {
    --color-muted: var(--role-muted);
}

.new-tab :deep(.p-button) {
    text-shadow: none;
}
</style>
