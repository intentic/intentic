<!-- THE STRIP OF INTENTIC BROWSER: what is open, and nothing else. A website, a sandbox and an app of one are each a tab; the
     sandboxes that are not open are found on a new tab (newTab/NewTab.vue), and what waits in them is counted on the +. At
     the right this computer and its reader (StripEnd.vue). One tab is lifted out of it, which is what the page under it
     shows. Any of them can be in a window of its own instead (ownWindows.ts), and then its place on the strip stays.
     It is the window's title bar where the browser is all there is in it (controlsReserve.ts), and ON INTENTIC OS THE BAR OF
     THE WHOLE SCREEN (systemEnd.ts): there the browser is what the computer starts with, and This computer, the one place
     that is no page of it, draws the same strip over itself (shell/os/ComputerStrip.vue). The app does what is asked here in the
     browser's window whichever of the two is on the screen (its browser/screen.rs).
     (2026-12-25, the owner: "stop showing all sandboxes person has on tabs"; until then every one stood at its left end.) -->
<script setup lang="ts">
import { writeClipboard } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, inject, onBeforeUnmount, shallowRef, useTemplateRef, watchEffect } from "vue";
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
import { type TabMenuActions, tabMenu } from "../../../features/browsers/pageTabMenu";
import type { StripTab } from "../../../features/browsers/stripTab";
import SendToSandbox from "../agents/SendToSandbox.vue";
import { closedOf, nativeTabOf, pageOf, placeOnStrip, stripTabOf } from "../localTabs";
import { sandboxSettingsPath } from "../sandboxPaths";
import { provideBarPanels } from "./barPanels";
import { stripCarrier, useDocking } from "./ownWindows";
import StripEnd from "./StripEnd.vue";
import { SYSTEM_END } from "./systemEnd";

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
const systemEnd = inject(SYSTEM_END, undefined);
const isBar = computed(() => systemEnd !== undefined && (computer || state === undefined || state.screen === true));
const root = document.documentElement;
watchEffect(() => root.toggleAttribute(`data-os-bar`, isBar.value));
onBeforeUnmount(() => root.removeAttribute(`data-os-bar`));
provideBarPanels();

const tabs = computed(() => state?.tabs ?? []);
const front = computed(() => (computer ? undefined : (state?.active ?? undefined)));
const boxOf = (id: string | undefined): LocalBrowserListed | undefined => roster?.sandboxes.find((box) => box.id === id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, front.value ?? null)));
const pinned = computed(() => new Set(tabs.value.filter((tab) => tab.pinned === true).map((tab) => String(tab.id))));

const tabWords = computed(() => ({
    newTab: t(`browsers.browsers.newTab`),
    intentic: `Intentic`,
    runsHere: t(`local.browser.runsHere`),
    streamed: t(`local.browser.streamed`),
}));
const natives = computed(() => new Map((state?.native ?? []).map((native) => [nativeTabOf(native, tabWords.value, boxOf(native.sandbox)), native.window])));
const needing = (count: number): string => t(`home.otherSandboxes.needing`, { count }, count);
// What waits in a sandbox is counted on its tab, but for the one in front, whose own page says it.
const waitingIn = (tab: LocalBrowserTab): StripTab[`waiting`] => {
    const count = tab.drawn === `editor` && tab.id !== front.value ? (boxOf(tab.sandbox)?.needsYou ?? 0) : 0;
    return count === 0 ? undefined : { count, note: needing(count) };
};
const strip = computed(() => [
    ...tabs.value.map((tab): StripTab => ({ ...stripTabOf(tab, tabWords.value, boxOf(tab.sandbox)), waiting: waitingIn(tab) })),
    ...natives.value.keys(),
]);
// And in the ones that are not open, on the way to them, but for while a new tab says it of each. The clock of Intentic OS's
// bar has it of every one (shell/os/OsInbox.vue).
const waitingUnopened = computed(() => {
    const isSaid = isBar.value || tabs.value.some((tab) => tab.id === front.value && tab.url === ``);
    const open = new Set(tabs.value.map((tab) => (tab.drawn === `editor` ? tab.sandbox : undefined)));
    const count = isSaid ? 0 : (roster?.sandboxes ?? []).reduce((sum, box) => sum + (open.has(box.id) ? 0 : (box.needsYou ?? 0)), 0);
    return count === 0 ? undefined : { count, note: needing(count) };
});
const idOf = (tab: StripTab): number => Number(tab.id);
const onTab = (verb: `select` | `close`, tab: StripTab): void => {
    const window = natives.value.get(tab);
    if (window === undefined) {
        act({ do: verb, id: idOf(tab) });
    } else {
        act({ do: verb === `select` ? `raiseNative` : `closeNative`, window });
    }
};

// From This computer back to the tab that was in front, or a new one where the browser has none.
const toBrowser = (): void => {
    const last = state?.active ?? undefined;
    act(last === undefined ? { do: `open` } : { do: `select`, id: last });
};

/* OFF THE STRIP AND BACK: a tab dragged off it, and a window of one's own dragged back over it. */
const tabStrip = useTemplateRef<{ placeAt: (id: string, x: number) => number }>(`tabStrip`);
const placeOf = (id: string, to: number): number => placeOnStrip(tabs.value, Number(id), to);
const tabCarrier = stripCarrier((step) => host.carry(step), placeOf);
const docking = useDocking(host, ({ id, x }) =>
    act({ do: `putBack`, id, to: placeOf(String(id), tabStrip.value?.placeAt(String(id), x) ?? tabs.value.length) }),
);
const dockingTab = computed(() => (docking.value === undefined ? undefined : { id: String(docking.value.id), x: docking.value.x }));

// A tab on its way to a sandbox, while the reader is asked what goes with it.
const sending = shallowRef<{ readonly sandbox: LocalBrowserSandbox; readonly tab: { readonly id: number; readonly url: string } }>();
const dockOf = (sandbox: string): TabMenuActions[`dock`] => {
    const held = boxOf(sandbox)?.docked === true;
    return roster?.dock === undefined ? undefined : { held, turn: () => act({ do: `dock`, sandbox, on: !held }) };
};
const menuOf = (tab: StripTab): MenuItem[] => {
    const listed = pages.value.find((candidate) => candidate.id === tab.id);
    const id = idOf(tab);
    const at = tabs.value.findIndex((candidate) => candidate.id === id);
    const own = tabs.value[at];
    if (listed === undefined || own === undefined) {
        return [];
    }
    const { sandbox: box } = own;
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
            settings: t(`shared.settings`),
            keepInDock: t(`local.dock.keep`),
            removeFromDock: t(`local.dock.remove`),
            closeOthers: t(`browsers.browsers.closeOtherTabs`),
            closeRight: t(`browsers.browsers.closeTabsRight`),
            reopen: t(`browsers.browsers.reopenClosedTab`),
            recentlyClosed: t(`browsers.browsers.recentlyClosed`),
        },
        act: {
            reload: () => act({ do: `reload`, id }),
            // A sandbox has one tab, and an app in one is the same app in another.
            duplicate: own.drawn === undefined ? () => act({ do: `open`, url: listed.url }) : undefined,
            pin: (on) => act({ do: `pin`, id, pinned: on }),
            ownWindow: { out: tab.out !== undefined, move: () => act({ do: tab.out === undefined ? `takeOut` : `putBack`, id }) },
            copyAddress: () => void writeClipboard(listed.url),
            settings: own.drawn === `editor` && box !== undefined ? () => act({ do: `sandbox`, path: sandboxSettingsPath(box) }) : undefined,
            dock: own.drawn === `editor` && box !== undefined ? dockOf(box) : undefined,
            // A sandbox has none of this computer's files, and is itself no page of another's browser.
            openInSandbox: (own.drawn !== undefined || listed.url.startsWith(`file:`) ? [] : sandboxes).map((sandbox) => ({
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
        <LiveTabStrip
            ref="tabStrip"
            class="min-h-8 min-w-0 flex-1"
            :tabs="strip"
            :active-id="front === undefined ? undefined : String(front)"
            :launcher="false"
            :menu-of="menuOf"
            :carrier="tabCarrier"
            :docking="dockingTab"
            :new-tab-note="waitingUnopened"
            @pick="(tab) => onTab(`select`, tab)"
            @close="(tab) => onTab(`close`, tab)"
            @quick-open="act({ do: `open` })"
            @move="(tab, to) => act({ do: `move`, id: idOf(tab), to: placeOf(tab.id, to) })"
            @put-back="(tab) => act({ do: `putBack`, id: idOf(tab) })"
        />
        <StripEnd
            :roster="roster"
            :system="isBar ? systemEnd : undefined"
            :computer="computer === true"
            :panel="host.systemPanel"
            @go="(path) => act({ do: `sandbox`, path })"
            @passwords="host.openPasswords(`kept`)"
            @leave-computer="toBrowser"
        >
            <slot />
        </StripEnd>
        <SendToSandbox v-if="sending" :host="host" :sandbox="sending.sandbox" :tab="sending.tab" @done="sending = undefined" />
    </div>
</template>
