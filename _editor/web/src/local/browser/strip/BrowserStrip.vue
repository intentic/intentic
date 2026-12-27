<!-- THE STRIP OF INTENTIC BROWSER: what is open, and nothing else. A website, a sandbox and an app of one are each a tab; the
     sandboxes that are not open are found under the + (opener/OpenPanel.vue), and what waits in them is counted on it. At
     the right this computer and its reader (StripEnd.vue). What is lifted out of it is what the stage under it shows: one tab,
     or a few side by side, which stand here as one.
     A TAB IS IN ONE PLACE (2026-12-26), and a press on it shows it there: none is drawn here that is in another window, and
     one dragged to another goes there whole (split/useTabCarry.ts). Until then a tab taken out left its mark behind, which
     raised a window where every other tab switched the page.
     It is the window's title bar where the browser is all there is in it (controlsReserve.ts), and ON INTENTIC OS THE BAR OF
     THE WHOLE SCREEN (systemEnd.ts), a bar to each monitor. What a sandbox there runs on this computer, and This computer
     itself, are tabs of it as well, whose windows the app puts under it.
     (2026-12-25, the owner: "stop showing all sandboxes person has on tabs"; until then every one stood at its left end.) -->
<script setup lang="ts">
import { writeClipboard } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, inject, shallowRef, useTemplateRef, watch } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserBeside,
    LocalBrowserHost,
    LocalBrowserListed,
    LocalBrowserRoster,
    LocalBrowserSandbox,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../../app/environments/localHost";
import type { PageMarks } from "../../../features/browsers/bookmarks/bookmarkTree";
import LiveTabStrip from "../../../features/browsers/LiveTabStrip.vue";
import { type TabMenuActions, tabMenu } from "../../../features/browsers/pageTabMenu";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import type { StripTab } from "../../../features/browsers/stripTab";
import SendToSandbox from "../agents/SendToSandbox.vue";
import { closedOf, isAmongPinned, pageOf, placeOnStrip, stripTabOf } from "../localTabs";
import OpenPanel from "../opener/OpenPanel.vue";
import type { OpenThing } from "../opener/openThings";
import { sandboxSettingsPath } from "../sandboxPaths";
import { hasRoomFor, inFront } from "../split/splitLayout";
import AllTabs from "./AllTabs.vue";
import { provideBarPanels } from "./barPanels";
import StripEnd from "./StripEnd.vue";
import { SYSTEM_END } from "./systemEnd";

const { host, state, roster, sandboxes, carrier, marks, thingCarrier } = defineProps<{
    host: LocalBrowserHost;
    /** Of the window whose strip this is, once it is known. */
    state: LocalBrowserState | undefined;
    /** The person and their sandboxes; none on a strip that has a rail beside it for them. */
    roster: LocalBrowserRoster | undefined;
    /** Whose agents a tab can be sent to. */
    sandboxes: readonly LocalBrowserSandbox[];
    /** What has a tab dragged off it. */
    carrier: StripCarrier<StripTab>;
    /** And what is dragged out of the +. */
    thingCarrier: StripCarrier<OpenThing>;
    /** The bookmarks and the sites' icons, for what the + finds. */
    marks: PageMarks;
}>();
const emit = defineEmits<{
    open: [thing: OpenThing, beside: LocalBrowserBeside | undefined];
    aim: [thing: OpenThing | undefined];
}>();

const t = useT();
const act = (asked: LocalBrowserAct): void => void host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));

// Taken for the screen's until the app has said.
const systemEnd = inject(SYSTEM_END, undefined);
const isBar = computed(() => systemEnd !== undefined && (state === undefined || state.screen === true));
provideBarPanels();

const tabs = computed(() => state?.tabs ?? []);
const front = computed(() => state?.active ?? undefined);
const shown = computed(() => new Set(inFront(tabs.value, front.value).map((tab) => tab.id)));
const boxOf = (id: string | undefined): LocalBrowserListed | undefined => roster?.sandboxes.find((box) => box.id === id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, front.value ?? null)));
const pinned = computed(() => new Set(tabs.value.filter((tab) => tab.pinned === true).map((tab) => String(tab.id))));

const tabWords = computed(() => ({
    newTab: t(`browsers.browsers.newTab`),
    intentic: `Intentic`,
    runsHere: t(`local.browser.runsHere`),
    streamed: t(`local.browser.streamed`),
    thisComputer: t(`sandbox.sandboxSwitcher.thisComputer`),
}));
const needing = (count: number): string => t(`home.otherSandboxes.needing`, { count }, count);
// What waits in a sandbox is counted on its tab, but for one in front, whose own page says it.
const waitingIn = (tab: LocalBrowserTab): StripTab[`waiting`] => {
    const count = tab.drawn === `editor` && !shown.value.has(tab.id) ? (boxOf(tab.sandbox)?.needsYou ?? 0) : 0;
    return count === 0 ? undefined : { count, note: needing(count) };
};
const stripTab = (tab: LocalBrowserTab): StripTab => stripTabOf(tab, tabWords.value, boxOf(tab.sandbox), isAmongPinned(tabs.value, tab));
const strip = computed(() => tabs.value.map((tab): StripTab => ({ ...stripTab(tab), waiting: waitingIn(tab) })));
const elsewhere = async (): Promise<readonly StripTab[]> => (await host.elsewhere()).map(stripTab);
// And in the ones that are not open, on the way to them, but for while a new tab says it of each. The clock of Intentic OS's
// bar has it of every one (shell/os/OsInbox.vue).
const waitingUnopened = computed(() => {
    const isSaid = isBar.value || tabs.value.some((tab) => shown.value.has(tab.id) && tab.url === ``);
    const open = new Set(tabs.value.map((tab) => (tab.drawn === `editor` ? tab.sandbox : undefined)));
    const count = isSaid ? 0 : (roster?.sandboxes ?? []).reduce((sum, box) => sum + (open.has(box.id) ? 0 : (box.needsYou ?? 0)), 0);
    return count === 0 ? undefined : { count, note: needing(count) };
});
const idOf = (tab: StripTab): number => Number(tab.id);
const onTab = (verb: `select` | `close`, tab: StripTab): void => act({ do: verb, id: idOf(tab) });

// From This computer back to the tab that was in front before it, or a new one where nothing else is open.
const isComputer = computed(() => tabs.value.some((tab) => tab.id === front.value && tab.program === `computer`));
let last: number | undefined;
watch([front, isComputer], ([id, now]) => (last = now ? last : id), { immediate: true });
const leaveComputer = (): void => {
    const others = tabs.value.filter((tab) => tab.program !== `computer`);
    const back = others.find((tab) => tab.id === last) ?? others.at(-1);
    act(back === undefined ? { do: `open` } : { do: `select`, id: back.id });
};

// The private tabs of Intentic OS's screen are there and back by one press, while there are any.
const privacy = computed(() => {
    const count = state?.privateTabs ?? 0;
    const on = state?.private === true;
    return state?.screen === true && (on || count > 0) ? { count, on } : undefined;
});

// The + lists what there is to open over the page that is there. In private there is nothing to list, so it is a tab at once.
const tabStrip = useTemplateRef<{ plus: HTMLElement | undefined }>(`tabStrip`);
const opener = useTemplateRef<{ isOpen: boolean; toggle: () => void }>(`opener`);
const openNew = (): void => {
    if (state?.private === true) {
        act({ do: `open` });
    } else {
        opener.value?.toggle();
    }
};
defineExpose({ openNew });

const placeOf = (id: string, to: number): number => placeOnStrip(tabs.value, Number(id), to);

// A tab on its way to a sandbox, while the reader is asked what goes with it.
const sending = shallowRef<{ readonly sandbox: LocalBrowserSandbox; readonly tab: { readonly id: number; readonly url: string } }>();
const bar = useTemplateRef<HTMLElement>(`bar`);
// Where else tab `own` can stand. What is side by side has a strip's width of its own to be so in.
const placesOf = ({ id, split }: LocalBrowserTab): Pick<TabMenuActions, `beside` | `split` | `part` | `newWindow` | `toWindow`> => {
    const isShown = shown.value.has(id);
    const hasRoom = hasRoomFor(shown.value.size + 1, bar.value?.clientWidth ?? 0);
    return {
        beside: !isShown && hasRoom ? () => act({ do: `beside`, id, side: `right` }) : undefined,
        split: isShown && hasRoom ? () => act({ do: `open`, beside: { by: id, side: `right` } }) : undefined,
        part: split === undefined ? undefined : () => act({ do: `part`, id }),
        newWindow: state?.screen !== true && tabs.value.length > 1 ? () => act({ do: `toWindow`, id }) : undefined,
        toWindow: (state?.windows ?? []).map((other) => ({
            // A computer's own panel has no name anybody knows it by.
            label: other.name === `` ? t(`local.browser.tabPlace.toOtherMonitor`) : t(`local.browser.tabPlace.toWindow`, { name: other.name }),
            monitor: other.monitor === true,
            run: () => act({ do: `toWindow`, id, window: other.id }),
        })),
    };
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
        program: own.program !== undefined,
        pages: pages.value,
        pinned: pinned.value,
        closed: (state?.closed ?? []).map(closedOf),
        words: {
            reload: t(`browsers.browsers.reloadTab`),
            duplicate: t(`browsers.browsers.duplicateTab`),
            pin: t(`local.browser.pinTab`),
            unpin: t(`local.browser.unpinTab`),
            beside: t(`local.browser.tabPlace.beside`),
            split: t(`local.browser.tabPlace.split`),
            part: t(`local.browser.tabPlace.part`),
            newWindow: t(`local.browser.tabPlace.newWindow`),
            mute: t(`browsers.browsers.muteTab`),
            unmute: t(`browsers.browsers.unmuteTab`),
            copyAddress: t(`browsers.browsers.copyTabAddress`),
            openInYours: t(`browsers.browsers.openInYourBrowser`),
            close: t(`browsers.browsers.closeTab`),
            settings: t(`shared.settings`),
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
            ...placesOf(own),
            copyAddress: () => void writeClipboard(listed.url),
            settings: own.drawn === `editor` && box !== undefined ? () => act({ do: `sandbox`, path: sandboxSettingsPath(box) }) : undefined,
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
    <div ref="bar" data-window-bar class="@container relative flex h-(--bar-height) shrink-0 items-end bg-canvas pt-1">
        <LiveTabStrip
            ref="tabStrip"
            class="min-h-8 min-w-0 flex-1"
            :tabs="strip"
            :active-id="front === undefined ? undefined : String(front)"
            :launcher="false"
            :menu-of="menuOf"
            :carrier="carrier"
            :new-tab-note="waitingUnopened"
            :new-tab-open="state?.private === true ? undefined : opener?.isOpen === true"
            @pick="(tab) => onTab(`select`, tab)"
            @close="(tab) => onTab(`close`, tab)"
            @quick-open="openNew"
            @move="(tab, to) => act({ do: `move`, id: idOf(tab), to: placeOf(tab.id, to) })"
        >
            <template #list="{ crowded }">
                <AllTabs
                    :tabs="strip"
                    :active-id="front === undefined ? undefined : String(front)"
                    :elsewhere="elsewhere"
                    :crowded="crowded"
                    @pick="(tab) => onTab(`select`, tab)"
                    @close="(tab) => onTab(`close`, tab)"
                />
            </template>
        </LiveTabStrip>
        <StripEnd
            :roster="roster"
            :system="isBar ? systemEnd : undefined"
            :computer="isComputer"
            :privacy="privacy"
            :panel="host.systemPanel"
            @go="(path) => act({ do: `sandbox`, path })"
            @passwords="host.openPasswords(`kept`)"
            @leave-computer="leaveComputer"
            @private="act({ do: `private` })"
        />
        <OpenPanel
            ref="opener"
            :host="host"
            :state="state"
            :roster="roster"
            :marks="marks"
            :anchor="tabStrip?.plus"
            :bar="bar"
            :carrier="thingCarrier"
            @open="(thing, beside) => emit(`open`, thing, beside)"
            @aim="(thing) => emit(`aim`, thing)"
            @go="(path) => act({ do: `sandbox`, path })"
            @pin="(sandbox, pinned) => act({ do: `pinSandbox`, sandbox, pinned })"
        />
        <SendToSandbox v-if="sending" :host="host" :sandbox="sending.sandbox" :tab="sending.tab" @done="sending = undefined" />
    </div>
</template>
