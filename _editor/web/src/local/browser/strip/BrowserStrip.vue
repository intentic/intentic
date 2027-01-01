<!-- THE STRIP OF INTENTIC BROWSER: what is open, and nothing else. A website, a sandbox and an app of one are each a tab; the
     sandboxes that are not open are found under the + (opener/OpenPanel.vue), and what waits in them is counted on it. At
     the right this computer and its reader (StripEnd.vue). What is lifted on it is what the stage under it shows: one tab,
     or a few side by side, which stand here as one. It is lifted clear of what is under the strip, which is the bar or, with
     that folded away, the page (2026-12-30).
     A TAB IS IN ONE PLACE (2026-12-26), and a press on it shows it there: none is drawn here that is in another window, and
     one dragged to another goes there whole (split/useTabCarry.ts). Until then a tab taken out left its mark behind, which
     raised a window where every other tab switched the page.
     It is the window's title bar where the browser is all there is in it (controlsReserve.ts), and ON INTENTIC OS THE BAR OF
     THE WHOLE SCREEN (systemEnd.ts), a bar to each monitor. What a sandbox there runs on this computer, and a page of the
     app's own (Passwords, Repair), are tabs of it as well, whose windows the app puts under it. The desktop there is no tab, and
     has the bar's first place (DesktopMark.vue).
     (2026-12-25, the owner: "stop showing all sandboxes person has on tabs"; until then every one stood at its left end.) -->
<script setup lang="ts">
import { writeClipboard } from "@intentic/ui/clipboard";
import { oneLine } from "@intentic/base/one-line";
import { passedOn } from "@intentic/base/tracking";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, inject, shallowRef, useTemplateRef } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserBeside,
    LocalBrowserHost,
    LocalBrowserListed,
    LocalBrowserRoster,
    LocalBrowserSandbox,
    LocalBrowserState,
    LocalBrowserTab,
    LocalBrowserUnnamed,
} from "../../../app/environments/localHost";
import { USUAL_ACCOUNT } from "../../../app/environments/localHost/localBrowserHost";
import type { PageMarks } from "../../../features/browsers/bookmarks/bookmarkTree";
import LiveTabStrip from "../../../features/browsers/LiveTabStrip.vue";
import { type TabMenuActions, tabMenu } from "../../../features/browsers/pageTabMenu";
import type { StripCarrier } from "../../../features/browsers/strip/stripCarry";
import type { StripTab } from "../../../features/browsers/stripTab";
import { accountFaces, withAccount } from "../accounts/accountMark";
import SendToSandbox from "../agents/SendToSandbox.vue";
import type { BrowserCommand } from "../browserCommands";
import { closedOf, desktopOf, isAmongPinned, pageOf, placeOnStrip, stripTabOf, tabsOnStrip } from "../localTabs";
import OpenPanel from "../opener/OpenPanel.vue";
import type { OpenThing } from "../opener/openThings";
import { hasRoomFor, inFront } from "../split/splitLayout";
import AllTabs from "./AllTabs.vue";
import { provideBarPanels } from "./barPanels";
import DesktopMark from "./DesktopMark.vue";
import StripEnd from "./StripEnd.vue";
import { SYSTEM_END } from "./systemEnd";
import { soundOf, usePlaying } from "./usePlaying";

const { host, state, roster, sandboxes, carrier, marks, commands, thingCarrier, folded } = defineProps<{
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
    /** The sites' icons, for what the + finds. */
    marks: PageMarks;
    /** What the browser does, which the + finds too. */
    commands: readonly BrowserCommand[];
    /** The bar goes into the tab in front, and comes back out of it (fold/useFold.ts). */
    folded: StripTab[`folded`];
}>();
const emit = defineEmits<{
    open: [thing: OpenThing, beside: LocalBrowserBeside | undefined];
    aim: [thing: OpenThing | undefined];
    /** The bar is to come out of the tab in front, or to go back into it. */
    bar: [];
    /** A page is to open with an account that is still to be named. */
    nameAccount: [wanted: LocalBrowserUnnamed];
}>();

const t = useT();
const act = (asked: LocalBrowserAct): void => void host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));

// Taken for the screen's until the app has said.
const systemEnd = inject(SYSTEM_END, undefined);
const isBar = computed(() => systemEnd !== undefined && (state === undefined || state.screen === true));
provideBarPanels();

const { playing, does } = usePlaying(host);
const tabs = computed(() => tabsOnStrip(state));
const front = computed(() => (desktopOf(state) === undefined ? (state?.active ?? undefined) : undefined));
const shown = computed(() => new Set(inFront(tabs.value, front.value).map((tab) => tab.id)));
const boxOf = (id: string | undefined): LocalBrowserListed | undefined => roster?.sandboxes.find((box) => box.id === id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, front.value ?? null)));
const pinned = computed(() => new Set(tabs.value.filter((tab) => tab.pinned === true).map((tab) => String(tab.id))));

const tabWords = computed(() => ({
    newTab: t(`browsers.browsers.newTab`),
    intentic: `Intentic`,
    runsHere: t(`local.browser.runsHere`),
    streamed: t(`local.browser.streamed`),
}));
const needing = (count: number): string => t(`home.otherSandboxes.needing`, { count }, count);
// What waits in a sandbox is counted on its tab, but for one in front, whose own page says it.
const waitingIn = (tab: LocalBrowserTab): StripTab[`waiting`] => {
    const count = tab.drawn === `editor` && !shown.value.has(tab.id) ? (boxOf(tab.sandbox)?.needsYou ?? 0) : 0;
    return count === 0 ? undefined : { count, note: needing(count) };
};
const accounts = computed(() => state?.accounts ?? []);
const faces = computed(() => accountFaces(accounts.value));
const accountOf = ({ account }: LocalBrowserTab) => (account === undefined ? undefined : faces.value.get(account));
const stripTab = (tab: LocalBrowserTab): StripTab =>
    withAccount(stripTabOf(tab, tabWords.value, boxOf(tab.sandbox), isAmongPinned(tabs.value, tab)), accountOf(tab));
const strip = computed(() =>
    tabs.value.map((tab): StripTab => ({
        ...stripTab(tab),
        waiting: waitingIn(tab),
        sound: soundOf(playing.value, tab.id),
        folded: tab.id === front.value ? folded : undefined,
    })),
);
// With the one another window's reader holds over this one, which is no tab of this strip before it is let go.
const withArriving = computed((): readonly StripTab[] =>
    state?.arriving === undefined
        ? strip.value
        : [...strip.value, { ...stripTab(state.arriving), movable: false, closable: false, pin: undefined, arriving: true }],
);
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
// A tab on its way to a sandbox, while the reader is asked what goes with it.
const sending = shallowRef<{ readonly sandbox: LocalBrowserSandbox; readonly tab: InstanceType<typeof SendToSandbox>[`$props`][`tab`] }>();
const bar = useTemplateRef<HTMLElement>(`bar`);
defineExpose({ openNew, bar });
// Whether one more can stand with tab `id` and what it is side by side with, which have the strip's width to be so in.
const hasRoomBy = (id: number): boolean => hasRoomFor(inFront(tabs.value, id).length + 1, bar.value?.clientWidth ?? 0);
const canJoin = (tab: StripTab, by: StripTab): boolean => hasRoomBy(idOf(by));
// A menu is as wide as its longest row.
const NAME_MOST = 32;
const nameOf = (id: number | undefined): string => oneLine(strip.value.find((tab) => idOf(tab) === id)?.label ?? ``, NAME_MOST);
// Tab `id` side by side with another: one behind, with the one in front, and that one with whichever is picked.
const joinOf = (id: number): TabMenuActions[`join`] => {
    if (!shown.value.has(id)) {
        return front.value === undefined || !hasRoomBy(front.value)
            ? undefined
            : { label: t(`local.browser.tabPlace.joinOne`, { name: nameOf(front.value) }), run: () => act({ do: `beside`, id, side: `right` }) };
    }
    if (!hasRoomBy(id)) {
        return undefined;
    }
    const openNewBy = (): void => act({ do: `open`, beside: { by: id, side: `right` } });
    const others = strip.value.filter((tab) => !shown.value.has(idOf(tab)));
    return others.length === 0
        ? { label: t(`local.browser.tabPlace.joinNew`), run: openNewBy }
        : {
              label: t(`local.browser.tabPlace.join`),
              among: [
                  { label: t(`browsers.browsers.newTab`), icon: `plus`, run: openNewBy },
                  ...others.map((tab) => ({
                      label: nameOf(idOf(tab)),
                      icon: tab.icon,
                      run: () => act({ do: `beside`, id: idOf(tab), by: id, side: `right` }),
                  })),
              ],
          };
};
// The one in front stays that, whichever goes.
const separateOf = (id: number): TabMenuActions[`separate`] => {
    const all = (): void => act({ do: `separate`, id });
    const count = inFront(tabs.value, id).length;
    if (count < 2) {
        return undefined;
    }
    return count === 2
        ? [{ label: t(`local.browser.tabPlace.separate`), run: all }]
        : [
              {
                  label: t(`local.browser.tabPlace.separateOne`),
                  run: () => act(id === front.value ? { do: `part`, id } : { do: `part`, id, behind: true }),
              },
              { label: t(`local.browser.tabPlace.separateAll`), run: all },
          ];
};
// Tab `id`'s page once more, signed in with another account than it is.
const openWithOf = ({ id, account: own, drawn, program }: LocalBrowserTab): TabMenuActions[`openWith`] => {
    if (state?.takesAccounts !== true || drawn !== undefined || program !== undefined) {
        return undefined;
    }
    const nameOne = (): void => emit(`nameAccount`, { tab: id });
    const label = t(`local.browser.accounts.openWith`);
    if (accounts.value.length === 0) {
        return { label, run: nameOne };
    }
    const others = [{ id: USUAL_ACCOUNT, name: t(`local.browser.accounts.usual`) }, ...accounts.value].filter(
        (other) => other.id !== (own ?? USUAL_ACCOUNT),
    );
    return {
        label,
        among: [
            ...others.map((other) => ({ label: other.name, icon: `user` as const, run: () => act({ do: `as`, id, account: other.id }) })),
            { label: t(`local.browser.accounts.new`), icon: `plus`, run: nameOne },
        ],
    };
};
// Where else tab `id` can stand.
const placesOf = (id: number): Pick<TabMenuActions, `join` | `separate` | `newWindow` | `toWindow`> => ({
    join: joinOf(id),
    separate: separateOf(id),
    newWindow: state?.screen !== true && tabs.value.length > 1 ? () => act({ do: `toWindow`, id }) : undefined,
    toWindow: (state?.windows ?? []).map((other) => ({
        // A computer's own panel has no name anybody knows it by.
        label: other.name === `` ? t(`local.browser.tabPlace.toOtherMonitor`) : t(`local.browser.tabPlace.toWindow`, { name: other.name }),
        name: other.name === `` ? t(`local.browser.tabPlace.otherMonitor`) : other.name,
        icon: other.monitor === true ? (`desktop` as const) : (`browsers` as const),
        run: () => act({ do: `toWindow`, id, window: other.id }),
    })),
});
const menuOf = (tab: StripTab): MenuItem[] => {
    const listed = pages.value.find((candidate) => candidate.id === tab.id);
    const id = idOf(tab);
    const at = tabs.value.findIndex((candidate) => candidate.id === id);
    const own = tabs.value[at];
    if (listed === undefined || own === undefined) {
        return [];
    }
    const { home } = own;
    const sound = soundOf(playing.value, id);
    const closeAll = (gone: readonly LocalBrowserTab[]): void =>
        gone.filter((other) => other.id !== id && other.pinned !== true).forEach((other) => act({ do: `close`, id: other.id }));
    return tabMenu({
        page: sound === undefined ? listed : { ...listed, audible: true, muted: sound === `muted` },
        program: own.program !== undefined,
        pages: pages.value,
        pinned: pinned.value,
        closed: (state?.closed ?? []).map((gone) => closedOf(gone, accountOf(gone)?.name)),
        words: {
            reload: t(`browsers.browsers.reloadTab`),
            duplicate: t(`browsers.browsers.duplicateTab`),
            pin: t(`local.browser.pinTab`),
            unpin: t(`local.browser.unpinTab`),
            pinBy: t(`browsers.browsers.doubleClick`),
            pinnedPage: t(`local.browser.pinnedPage`),
            newWindow: t(`local.browser.tabPlace.newWindow`),
            newWindowName: t(`local.browser.tabPlace.newWindowName`),
            moveTo: t(`local.browser.tabPlace.moveTo`),
            mute: t(`browsers.browsers.muteTab`),
            unmute: t(`browsers.browsers.unmuteTab`),
            copyAddress: t(`browsers.browsers.copyTabAddress`),
            openInYours: t(`browsers.browsers.openInYourBrowser`),
            yoursName: t(`browsers.browsers.yourBrowser`),
            openIn: t(`browsers.browsers.openIn`),
            close: t(`browsers.browsers.closeTab`),
            closeBy: t(`browsers.browsers.middleClick`),
            closeOthers: t(`browsers.browsers.closeOtherTabs`),
            closeRight: t(`browsers.browsers.closeTabsRight`),
            reopen: t(`browsers.browsers.reopenClosedTab`),
            recentlyClosed: t(`browsers.browsers.recentlyClosed`),
        },
        act: {
            reload: () => act({ do: `reload`, id }),
            // A sandbox has one tab, and an app in one is the same app in another.
            duplicate: own.drawn === undefined ? () => act({ do: `open`, url: listed.url, account: own.account ?? USUAL_ACCOUNT }) : undefined,
            openWith: openWithOf(own),
            pin: (on) => act({ do: `pin`, id, pinned: on }),
            pinnedPage: home === undefined || home === listed.url ? undefined : () => act({ do: `navigate`, id, url: home }),
            mute: (on) => does(id, { do: `mute`, on }),
            ...placesOf(id),
            copyAddress: () => void writeClipboard(state?.blocker?.on === true ? passedOn(listed.url) : listed.url),
            // A sandbox has none of this computer's files, and is itself no page of another's browser.
            openInSandbox: (own.drawn !== undefined || listed.url.startsWith(`file:`) ? [] : sandboxes).map((sandbox) => ({
                label: t(`local.browser.send.openIn`, { name: sandbox.name }),
                name: sandbox.name,
                icon: `box` as const,
                run: () =>
                    (sending.value = { sandbox, tab: { id, url: listed.url, account: accounts.value.find((held) => held.id === own.account) } }),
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
    <div ref="bar" data-window-bar class="@container relative flex h-(--browser-row) shrink-0 bg-canvas">
        <DesktopMark v-if="isBar" :front="desktopOf(state) !== undefined" @go="act({ do: `desktop` })" />
        <LiveTabStrip
            ref="tabStrip"
            class="min-w-0 flex-1"
            :tabs="withArriving"
            :active-id="front === undefined ? undefined : String(front)"
            :launcher="false"
            :menu-of="menuOf"
            :carrier="carrier"
            :joins="canJoin"
            :new-tab-note="waitingUnopened"
            :new-tab-open="state?.private === true ? undefined : opener?.isOpen === true"
            @pick="(tab) => (tab.folded === undefined ? onTab(`select`, tab) : emit(`bar`))"
            @close="(tab) => onTab(`close`, tab)"
            @pin="(tab) => act({ do: `pin`, id: idOf(tab), pinned: tab.pin !== `on` })"
            @quick-open="openNew"
            @mute="(tab) => does(idOf(tab), { do: `mute`, on: tab.sound === `playing` })"
            @move="(tab, to) => act({ do: `move`, id: idOf(tab), to: placeOnStrip(tabs, idOf(tab), to) })"
            @part="(tab, to) => act({ do: `part`, id: idOf(tab), to: placeOnStrip(tabs, idOf(tab), to, true) })"
            @join="(tab, by, side) => act({ do: `beside`, id: idOf(tab), by: idOf(by), side })"
            @separate="(tab) => act({ do: `separate`, id: idOf(tab), seam: true })"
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
            :privacy="privacy"
            :playing="playing"
            :small="state?.small"
            :panel="host.systemPanel"
            @go="(path) => act({ do: `sandbox`, path })"
            @passwords="host.openPasswords(`kept`)"
            @private="act({ do: `private` })"
            @play="does"
            @small="(on) => act({ do: `small`, on })"
            @tab="(id) => act({ do: `select`, id })"
            @look="(id) => act({ do: `lookAt`, id })"
        />
        <OpenPanel
            ref="opener"
            :host="host"
            :state="state"
            :roster="roster"
            :marks="marks"
            :commands="commands"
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
