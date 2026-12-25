<!-- THE STRIP OF INTENTIC BROWSER, in three parts that never trade places: at the left the places, the person's sandboxes
     (BrowserPlaces.vue); in the middle what is open, a web page or an app of a sandbox's alike; at the right this computer
     and its reader (StripEnd.vue). One thing is lifted out of it, which is what the page under it shows. Any of them can be
     in a window of its own instead (ownWindows.ts), and then its place on the strip stays.
     It is the window's title bar where the browser is all there is in it (controlsReserve.ts), and ON INTENTIC OS THE BAR OF
     THE WHOLE SCREEN: there the browser is what the computer starts with, and This computer, the one place that is no page
     of it, draws the same strip over itself (ComputerStrip.vue). The app does what is asked here in the browser's window
     whichever of the two is on the screen (its browser/screen.rs). -->
<script setup lang="ts">
import { writeClipboard } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watchEffect } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserHost,
    LocalBrowserListed,
    LocalBrowserRoster,
    LocalBrowserSandbox,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../../app/environments/localHost";
import LiveTabStrip from "../../../features/browsers/LiveTabStrip.vue";
import { tabMenu } from "../../../features/browsers/pageTabMenu";
import type { StripTab } from "../../../features/browsers/stripTab";
import { provideOsBarPanels } from "../../../shell/os/osBarPanels";
import { osShell } from "../../../shell/os/osShell";
import SendToSandbox from "../agents/SendToSandbox.vue";
import { closedOf, nativeTabOf, pageOf, placeOnStrip, stripTabOf } from "../localTabs";
import BrowserPlaces from "../places/BrowserPlaces.vue";
import { stripCarrier, useDocking } from "./ownWindows";
import StripEnd from "./StripEnd.vue";

const { host, state, roster, computer, sandboxes } = defineProps<{
    host: LocalBrowserHost;
    /** Of the window whose strip this is, once it is known. */
    state: LocalBrowserState | undefined;
    /** The person and their sandboxes; none on a strip that has a rail beside it for them. */
    roster: LocalBrowserRoster | undefined;
    /** Over This computer, which is what the screen shows: nothing on the strip but it is in front. */
    computer?: boolean;
    /** Whose agents a tab can be sent to. */
    sandboxes: readonly LocalBrowserSandbox[];
}>();

const t = useT();
const act = (asked: LocalBrowserAct): void => void host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));

// Taken for the screen's until the app has said, so no button of a window's is drawn there first.
const isBar = computed(() => osShell() && (computer || state === undefined || state.screen === true));
const root = document.documentElement;
watchEffect(() => root.toggleAttribute(`data-os-bar`, isBar.value));
onBeforeUnmount(() => root.removeAttribute(`data-os-bar`));
provideOsBarPanels();

const tabs = computed(() => state?.tabs ?? []);
const front = computed(() => (computer ? undefined : (state?.active ?? undefined)));
const editor = computed(() => state?.editor ?? undefined);
const boxOf = (id: string | undefined): LocalBrowserListed | undefined => roster?.sandboxes.find((box) => box.id === id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, front.value ?? null)));
const pinned = computed(() => new Set(tabs.value.filter((tab) => tab.pinned === true).map((tab) => String(tab.id))));

const tabWords = computed(() => ({
    newTab: t(`browsers.browsers.newTab`),
    runsHere: t(`local.browser.runsHere`),
    streamed: t(`local.browser.streamed`),
}));
const natives = computed(() => new Map((state?.native ?? []).map((native) => [nativeTabOf(native, tabWords.value, boxOf(native.sandbox)), native.window])));
const strip = computed(() => [...tabs.value.map((tab) => stripTabOf(tab, tabWords.value, boxOf(tab.sandbox))), ...natives.value.keys()]);
const idOf = (tab: StripTab): number => Number(tab.id);
const onTab = (verb: `select` | `close`, tab: StripTab): void => {
    const window = natives.value.get(tab);
    if (window === undefined) {
        act({ do: verb, id: idOf(tab) });
    } else {
        act({ do: verb === `select` ? `raiseNative` : `closeNative`, window });
    }
};

/* OFF THE STRIP AND BACK: a tab or a sandbox dragged off it, and a window of one's own dragged back over it. */
const tabStrip = useTemplateRef<{ placeAt: (id: string, x: number) => number }>(`tabStrip`);
const placeOf = (id: string, to: number): number => placeOnStrip(tabs.value, Number(id), to);
const tabCarrier = stripCarrier(
    (step) => host.carry(step),
    (id) => ({ tab: Number(id) }),
    placeOf,
);
const boxCarrier = stripCarrier(
    (step) => host.carry(step),
    (id) => ({ sandbox: id }),
    (_id, to) => to,
);
const docking = useDocking(host, ({ thing, x }) => {
    if (`tab` in thing) {
        const id = String(thing.tab);
        act({ do: `putBack`, thing, to: placeOf(id, tabStrip.value?.placeAt(id, x) ?? tabs.value.length) });
    } else {
        act({ do: `putBack`, thing });
    }
});
const dockingTab = computed(() => {
    const over = docking.value;
    return over !== undefined && `tab` in over.thing ? { id: String(over.thing.tab), x: over.x } : undefined;
});
const dockingBox = computed(() => (docking.value !== undefined && `sandbox` in docking.value.thing ? docking.value.thing.sandbox : undefined));

// A tab on its way to a sandbox, while the reader is asked what goes with it.
const sending = shallowRef<{ readonly sandbox: LocalBrowserSandbox; readonly tab: { readonly id: number; readonly url: string } }>();
const menuOf = (tab: StripTab): MenuItem[] => {
    const listed = pages.value.find((candidate) => candidate.id === tab.id);
    const id = idOf(tab);
    const at = tabs.value.findIndex((candidate) => candidate.id === id);
    if (listed === undefined) {
        return [];
    }
    const closeAll = (gone: readonly LocalBrowserTab[]): void =>
        gone.filter((other) => other.id !== id && other.pinned !== true).forEach((other) => act({ do: `close`, id: other.id }));
    return tabMenu({
        page: listed,
        pages: pages.value,
        pinned: pinned.value,
        closed: (state?.closed ?? []).map(closedOf),
        words: {
            reload: t(`browsers.browsers.reloadTab`),
            duplicate: t(`browsers.browsers.duplicateTab`),
            pin: t(`local.browser.pinTab`),
            unpin: t(`local.browser.unpinTab`),
            takeOut: t(`browsers.tabWindow.takeOut`),
            putBack: t(`browsers.tabWindow.putBack`),
            mute: t(`browsers.browsers.muteTab`),
            unmute: t(`browsers.browsers.unmuteTab`),
            copyAddress: t(`browsers.browsers.copyTabAddress`),
            openInYours: t(`browsers.browsers.openInYourBrowser`),
            close: t(`browsers.browsers.closeTab`),
            closeOthers: t(`browsers.browsers.closeOtherTabs`),
            closeRight: t(`browsers.browsers.closeTabsRight`),
            reopen: t(`browsers.browsers.reopenClosedTab`),
            recentlyClosed: t(`browsers.browsers.recentlyClosed`),
        },
        act: {
            reload: () => act({ do: `reload`, id }),
            duplicate: () => act({ do: `open`, url: listed.url }),
            pin: (on) => act({ do: `pin`, id, pinned: on }),
            ownWindow: { out: tab.out !== undefined, move: () => act({ do: tab.out === undefined ? `takeOut` : `putBack`, thing: { tab: id } }) },
            copyAddress: () => void writeClipboard(listed.url),
            // A sandbox has none of this computer's files.
            openInSandbox: (listed.url.startsWith(`file:`) ? [] : sandboxes).map((sandbox) => ({
                label: t(`local.browser.send.openIn`, { name: sandbox.name }),
                run: () => (sending.value = { sandbox, tab: { id, url: listed.url } }),
            })),
            close: () => act({ do: `close`, id }),
            closeOthers: () => closeAll(tabs.value),
            closeRight: () => closeAll(tabs.value.slice(at + 1)),
            reopen: (closed) => act(closed === undefined ? { do: `reopen` } : { do: `reopen`, id: Number(closed) }),
        },
    });
};
</script>

<template>
    <div
        data-window-bar
        class="@container relative flex h-(--bar-height) shrink-0 items-end bg-canvas pt-1"
        :class="docking === undefined ? `` : `pointer-events-none`"
    >
        <BrowserPlaces
            v-if="roster"
            :roster="roster"
            :current="computer ? undefined : editor?.sandbox"
            :computer="isBar ? (computer ? `front` : `listed`) : undefined"
            :away="state?.away ?? []"
            :docking="dockingBox"
            :carrier="boxCarrier"
            @go="(path) => act({ do: `sandbox`, path })"
            @take-out="(thing) => act({ do: `takeOut`, thing })"
            @put-back="(thing) => act({ do: `putBack`, thing })"
        />
        <LiveTabStrip
            ref="tabStrip"
            class="min-h-8 min-w-0 flex-1"
            :tabs="strip"
            :active-id="front === undefined ? undefined : String(front)"
            :launcher="false"
            :menu-of="menuOf"
            :carrier="tabCarrier"
            :docking="dockingTab"
            @pick="(tab) => onTab(`select`, tab)"
            @close="(tab) => onTab(`close`, tab)"
            @quick-open="act({ do: `open` })"
            @move="(tab, to) => act({ do: `move`, id: idOf(tab), to: placeOf(tab.id, to) })"
            @put-back="(tab) => act({ do: `putBack`, thing: { tab: idOf(tab) } })"
        />
        <StripEnd :roster="roster" :bar="isBar" @go="(path) => act({ do: `sandbox`, path })" @passwords="host.openPasswords(`kept`)">
            <slot />
        </StripEnd>
        <SendToSandbox v-if="sending" :host="host" :sandbox="sending.sandbox" :tab="sending.tab" @done="sending = undefined" />
    </div>
</template>
