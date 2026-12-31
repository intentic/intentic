<!-- WHAT THE PERSON OPENS, IN ONE ROW UNDER THE ASSISTANT (deskThings.ts). It never wraps, never moves for what is written or
     answered above it, and has no plate: it is the desktop's, and no dock.
     A name typed to the assistant lights its thing up here, in the place of the last one where it stands nowhere else. The
     keyboard comes down to that one, and goes back up. -->
<script setup lang="ts">
import { OWN_BROWSING_PROFILE } from "@intentic/sandbox-contract/schemas/browsing";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import { useBrowsingHistory } from "../../../features/browsers/omnibox/useBrowsingHistory";
import { useSiteIcon } from "../../../features/browsers/siteInfo/siteIcons";
import { frequentSites } from "../localTabs";
import AppOnTab from "../newTab/AppOnTab.vue";
import PlaceOnTab from "../newTab/PlaceOnTab.vue";
import { ownOf } from "../newTab/tabApps";
import { sitesOnTab } from "../newTab/tabSites";
import { appPath, copyPath } from "../sandboxPaths";
import { deskRow, type DeskThing, deskThings, MOST, namedBy } from "./deskThings";
import { type DeskRowHandle, useDeskHere } from "./useDesk";

const { roster } = defineProps<{ roster: LocalBrowserRoster | undefined }>();
/** Escape, or up: the keyboard is to go back to where it came from. */
const emit = defineEmits<{ leave: [key: `Escape` | `ArrowUp`] }>();

const t = useT();
const desk = useDeskHere();
const iconOf = useSiteIcon();
const { history, refresh } = useBrowsingHistory(ref(OWN_BROWSING_PROFILE));

const things = computed(() =>
    deskThings(roster, sitesOnTab(frequentSites(history.value.entries), true), {
        files: t(`shared.files`),
        downloads: t(`browsers.tools.downloads`),
        contacts: t(`sandbox.contacts.view.title`),
        settings: t(`shared.settings`),
        passwords: t(`local.browser.passwords`),
        getApps: t(`run.apps.getApps`),
        copyFrom: (name) => t(`local.browser.newTab.copyFrom`, { name }),
    }),
);
const own = computed(() => ownOf(roster?.sandboxes ?? []));
const ownThere = computed(() => (own.value?.making === undefined ? own.value : undefined));

/* AS MANY AS THERE IS ROOM FOR. */
const row = useTemplateRef<HTMLElement>(`row`);
// A tile and what is beside it (../newTab/PlaceOnTab.vue).
const TILE_REM = 7.5;
const fits = ref(MOST);
const sizes = new ResizeObserver(() => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    fits.value = Math.floor((row.value?.clientWidth ?? 0) / (TILE_REM * rem));
});
onMounted(() => {
    void refresh();
    if (row.value !== null) {
        sizes.observe(row.value);
    }
});
onBeforeUnmount(() => sizes.disconnect());
const standing = computed(() => deskRow(things.value, fits.value));
const named = computed(() => namedBy(things.value, desk?.room.value?.typed ?? ``));
// In the place of the way to the rest, which it is one of.
const last = computed(() => (named.value === undefined || standing.value.includes(named.value) ? undefined : named.value));
const shown = computed(() => (last.value === undefined ? standing.value : [...standing.value, last.value]));

const open = (thing: DeskThing, newTab = false): void => desk?.open(thing, { isNamed: thing === named.value, newTab });

/* THE KEYBOARD. */
const isHere = ref(false);
const tiles = (): readonly HTMLElement[] => [...(row.value?.querySelectorAll<HTMLElement>(`[data-desk-thing] > button, [data-desk-thing] > * > button:first-of-type`) ?? [])];
const STEPS: Readonly<Record<string, (at: number, count: number) => number>> = {
    ArrowLeft: (at, count) => (at - 1 + count) % count,
    ArrowRight: (at, count) => (at + 1) % count,
    Home: () => 0,
    End: (_at, count) => count - 1,
};
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape` || event.key === `ArrowUp`) {
        event.preventDefault();
        event.stopPropagation();
        emit(`leave`, event.key);
        return;
    }
    const step = STEPS[event.key];
    const all = tiles();
    const at = all.findIndex((tile) => tile === document.activeElement);
    if (step !== undefined && at !== -1) {
        event.preventDefault();
        all[step(at, all.length)]?.focus();
    }
};
const handle: DeskRowHandle = {
    focus: () => {
        const at = shown.value.findIndex((thing) => thing === named.value);
        tiles()[Math.max(at, 0)]?.focus();
    },
};
onMounted(() => desk !== undefined && (desk.row.value = handle));
onBeforeUnmount(() => {
    if (desk?.row.value === handle) {
        desk.row.value = undefined;
    }
});
</script>

<template>
    <nav
        ref="row"
        class="flex w-full items-start justify-center overflow-hidden"
        :aria-label="t(`local.browser.newTab.onThisPc`)"
        @keydown="onKey"
        @focusin="isHere = true"
        @focusout="isHere = false"
    >
        <div
            v-for="thing in shown"
            :key="thing === last ? `last` : thing.id"
            class="desk-thing relative flex shrink-0 rounded-2xl"
            :class="{ lit: thing === named }"
            data-desk-thing
        >
            <AppOnTab
                v-if="thing.app"
                :of="thing.app.of"
                :running="thing.app.running"
                :copies="ownThere !== undefined && thing.app.box !== ownThere"
                @open="open(thing)"
                @copy="ownThere && thing.app && desk?.go(copyPath(ownThere.id, { from: thing.app.box.id, pick: [`app:${thing.app.of.app.name}`] }))"
                @elsewhere="(other) => desk?.go(appPath(other.box.id, other.app))"
            />
            <PlaceOnTab v-else :icon="thing.icon ?? `box`" :image="thing.site && iconOf(thing.site)" :name="thing.name" :whole="thing.whole" @open="(newTab) => open(thing, newTab)" />
            <kbd v-if="thing === named" class="ui-keycap pointer-events-none absolute top-1 right-3" aria-hidden="true">{{ isHere ? `↵` : `↓` }}</kbd>
        </div>
        <div v-if="last === undefined" class="flex shrink-0" data-desk-thing data-desk-more>
            <PlaceOnTab icon="th-large" :name="t(`browsers.browsers.more`)" @open="desk?.more()" />
        </div>
    </nav>
</template>

<style scoped>
/* What is typed names it. The ring is that of what has the keyboard, which it gets with the next press. */
.desk-thing.lit {
    background-color: color-mix(in oklab, var(--color-card) 55%, transparent);
    outline: 2px solid var(--color-primary-500);
    outline-offset: -2px;
}
.desk-thing.lit :deep(button:focus-visible) {
    outline: none;
}
</style>
