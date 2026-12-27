<!-- A NEW TAB: the wallpaper, and on it what the person can open. First the sandbox this PC came with and its apps, then the
     apps of the ones they pinned, then their sandboxes, every one of them, since the strip shows only what is open: pressed,
     one takes this tab. Under them the sites
     this browser goes to most. The address bar
     above has the keyboard, and finds the same sandboxes by name. The picture is the one Intentic OS's screen and This
     computer have (skins/wallpapers.css `.os-desktop`), so a new tab there is the desktop itself. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { wantsNewTab } from "../../../features/browsers/bookmarks/bookmarkTree";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import { frequentSites } from "../localTabs";
import { SIGN_IN_PATH, sandboxPath } from "../sandboxPaths";
import PinnedApps from "./PinnedApps.vue";
import SandboxTile from "./SandboxTile.vue";
import { appBands, likeOf, ownOf } from "./tabApps";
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
}>();

const t = useT();
const iconOf = useSiteIcon();
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));
onMounted(() => void refresh());
const sites = computed(() => frequentSites(history.value.entries));
const boxes = computed(() => roster?.sandboxes ?? []);
const bands = computed(() => appBands(boxes.value));
const own = computed(() => ownOf(boxes.value));
const ownThere = computed(() => (own.value?.making === undefined ? own.value : undefined));
const ownHasApps = computed(() => bands.value.some((band) => band.box === own.value));
// One that cannot be opened yet has its place above, and keeps its number here: Alt+1–9 counts the whole list.
const tiles = computed(() => boxes.value.map((box, index) => ({ box, index })).filter(({ box }) => box.making === undefined));
// Rows as even as they can be, so none is left with one of them: 8 stand as 4 and 4, not as 7 and 1.
const MOST_IN_A_ROW = 7;
const TILE_REM = 7.5;
const width = computed(() => {
    const rows = Math.ceil(tiles.value.length / MOST_IN_A_ROW);
    return `${Math.ceil(tiles.value.length / Math.max(rows, 1)) * TILE_REM}rem`;
});
</script>

<template>
    <div class="os-desktop new-tab absolute inset-0 overflow-y-auto">
        <div class="mx-auto flex min-h-full w-full max-w-4xl flex-col justify-center gap-10 px-6 py-10">
            <ThisPc v-if="own && !ownHasApps" :box="own" :like="likeOf(boxes)" :others="boxes.length > 1" @go="(path) => emit(`go`, path)" />
            <PinnedApps
                v-for="band in bands"
                :key="band.box.id"
                :band="band"
                :copies-to="band.box === own ? undefined : ownThere"
                @go="(path) => emit(`go`, path)"
            />
            <section v-if="roster" class="flex flex-col items-center gap-4" :aria-label="t(`shared.sandboxes`)">
                <template v-if="boxes.length > 0">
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
                    <Button
                        v-if="tiles.length > 0 || own?.making?.failed"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.words.addSandbox`)"
                        @click="emit(`go`, ADD_SANDBOX_PATH)"
                    >
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>
                <template v-else>
                    <p class="text-sm font-medium text-content">
                        {{ roster.signedIn ? t(`local.browser.newTab.none`) : t(`local.browser.newTab.signedOut`) }}
                    </p>
                    <Button
                        size="small"
                        tier="accent"
                        :label="roster.signedIn ? t(`sandbox.words.addSandbox`) : t(`local.browser.you.signIn`)"
                        @click="emit(`go`, roster.signedIn ? ADD_SANDBOX_PATH : SIGN_IN_PATH)"
                    />
                </template>
            </section>
            <nav v-if="sites.length > 0" class="flex flex-wrap justify-center gap-1" :aria-label="t(`local.browser.newTab.sites`)">
                <button
                    v-for="site in sites"
                    :key="site.host"
                    type="button"
                    class="flex w-24 cursor-pointer flex-col items-center gap-1.5 rounded-xl px-1.5 py-2 transition-colors hover:bg-content/5 focus-visible:outline-2 focus-visible:outline-primary-500"
                    v-tooltip.bottom="site.title"
                    @click="(event) => emit(`open`, site.url, wantsNewTab(event))"
                    @auxclick.middle="emit(`open`, site.url, true)"
                >
                    <span class="flex size-8 items-center justify-center rounded-full bg-card text-xs text-muted uppercase">
                        <img v-if="iconOf(site.url)" :src="iconOf(site.url)" alt="" class="size-4 object-contain" />
                        <template v-else>{{ site.host.slice(0, 1) }}</template>
                    </span>
                    <span class="w-full truncate text-center text-2xs text-content">{{ site.host }}</span>
                </button>
            </nav>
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
