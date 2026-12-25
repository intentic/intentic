<!-- INTENTIC BROWSER ON THIS COMPUTER: the tabs, the address bar and the new tab round a web page that runs here, with the
     person's own sign-ins. Drawn from the sandbox browser's own parts, so the two are used
     the same way; the page itself is a webview the app lays over the stage below (usePageStage.ts). One page of it is a
     tile of This computer's, another is all there is in the browser's own window (BrowserWindow.vue).
     THAT WINDOW'S STRIP IS THE SCREEN'S TOP BAR (on Intentic OS there is no other), in three parts that never trade places:
     at the left the places, the person's sandboxes (BrowserPlaces.vue); in the middle what is open, a web page or an app
     of a sandbox's alike; at the right this computer and its reader (StripEnd.vue). One thing is lifted out of it, which
     is what the page under it shows. A sandbox, or an app of one, has the whole stage, up to the strip: the address bar is
     a web page's. Any of them can be in a window of its own instead (ownWindows.ts), and then its place on the strip stays.
     Drawn IN such a window (`state.own`) this has no strip: a web page's address bar is the window's bar, and what has no
     address has a bar of its own (OwnBar.vue), either with the way back. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, EmptyState, Icon, ui } from "@intentic/ui";
import { writeClipboard } from "@intentic/ui/clipboard";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserExtension,
    LocalBrowserHost,
    LocalBrowserListed,
    LocalBrowserRoster,
    LocalBrowserSandbox,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../app/environments/localHost";
import BookmarksBar from "../../features/browsers/bookmarks/BookmarksBar.vue";
import { bookmarksBarShown, toggleBookmarksBar } from "../../features/browsers/bookmarks/bookmarksBar";
import { useHeldAddress } from "../../features/browsers/heldAddress";
import BookmarkStar from "../../features/browsers/bookmarks/BookmarkStar.vue";
import { pageMarks } from "../../features/browsers/bookmarks/bookmarkTree";
import { provideSiteIcons } from "../../features/browsers/siteInfo/siteIcons";
import LibraryMenuItems from "../../features/browsers/bookmarks/LibraryMenuItems.vue";
import BrowserLibrary from "../../features/browsers/history/BrowserLibrary.vue";
import { useHistoryOverlay } from "../../features/browsers/history/historyOverlay";
import { engineName, searchUrl } from "../../features/browsers/omnibox/engines";
import LiveTabStrip from "../../features/browsers/LiveTabStrip.vue";
import Omnibox from "../../features/browsers/Omnibox.vue";
import { tabMenu } from "../../features/browsers/pageTabMenu";
import SiteInfo from "../../features/browsers/siteInfo/SiteInfo.vue";
import { filesOffered } from "../../features/workspace/explorer/transfer/dragSource";
import { useFilesDropped } from "../../features/workspace/explorer/transfer/useFilesDropped";
import type { StripTab } from "../../features/browsers/stripTab";
import { provideOsBarPanels } from "../../shell/os/osBarPanels";
import BrowserAgents from "./agents/BrowserAgents.vue";
import SendToSandbox from "./agents/SendToSandbox.vue";
import BrowserBlocker from "./BrowserBlocker.vue";
import BrowserDark from "./BrowserDark.vue";
import BrowserExtensions from "./BrowserExtensions.vue";
import BrowserPlaces from "./places/BrowserPlaces.vue";
import { sandboxPath } from "./places/sandboxPaths";
import CardAhead from "./CardAhead.vue";
import ExtensionOffer from "./ExtensionOffer.vue";
import { extensionAt, type StoreExtension } from "./extensionStores";
import LocalNewTab from "./LocalNewTab.vue";
import { provideLocalBrowsing } from "./localBrowsing";
import { addressShown, closedOf, fileIconOf, nativeTabOf, pageOf, placeOnStrip, pressedOf, stripTabOf } from "./localTabs";
import PageAsking from "./PageAsking.vue";
import ReadingView from "./reading/ReadingView.vue";
import OwnBar from "./strip/OwnBar.vue";
import { stripCarrier, useDocking } from "./strip/ownWindows";
import PutBack from "./strip/PutBack.vue";
import StripEnd from "./strip/StripEnd.vue";
import { usePageSite } from "./usePageSite";
import { usePageStage } from "./usePageStage";

const { host, sandboxes } = defineProps<{
    host: LocalBrowserHost;
    /** The browser's own window, whose strip has the person's sandboxes and the person on it, not where a rail beside it
     *  holds them. */
    sandboxes?: boolean;
}>();

const t = useT();
const state = shallowRef<LocalBrowserState>();
const isPrivate = computed(() => state.value?.private === true);
const { engine, bookmarks, icons } = provideLocalBrowsing(host, () => isPrivate.value);

const tabs = computed(() => state.value?.tabs ?? []);
const active = computed(() => tabs.value.find((tab) => tab.id === state.value?.active));
const editor = computed(() => state.value?.editor ?? undefined);
// A window with one thing in it, taken out of another's strip.
const isOwn = computed(() => state.value?.own === true);
// What is in front is a sandbox's own page, itself or an app of it, and no web page: nothing of the web's is about it.
const isPlace = computed(() => editor.value !== undefined || active.value?.sandbox !== undefined);
const roster = shallowRef<LocalBrowserRoster>();
const boxOf = (id: string | undefined): LocalBrowserListed | undefined => roster.value?.sandboxes.find((box) => box.id === id);
const box = computed(() => boxOf(editor.value?.sandbox ?? active.value?.sandbox));
// The page in front, a tab's or the sandboxes'.
const front = computed(() => editor.value?.page ?? active.value?.id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, state.value?.active ?? null)));
const page = computed(() => pages.value.find((listed) => listed.active && listed.url !== ``));
// What it is of where it is no site's: this computer's own.
const fileIcon = computed(() => (active.value === undefined ? undefined : fileIconOf(active.value)));
const marks = computed(() => pageMarks(bookmarks.nodes.value, pages.value, icons.value));
provideSiteIcons(computed(() => marks.value.icons));
const pinned = computed(() => new Set(tabs.value.filter((tab) => tab.pinned === true).map((tab) => String(tab.id))));
const pageSite = usePageSite(
    host,
    computed(() => page.value?.url),
);
const sitePermissions = computed(() => pageSite.site.value?.permissions.map(({ permission }) => permission) ?? []);

// The page's own right-click menu is the engine's to draw, in the words this page knows.
const menuWords = computed(() => {
    const names = { engine: engineName(engine.engine.value) };
    return {
        openTab: t(`local.browser.pageMenu.openTab`),
        openWindow: t(`local.browser.pageMenu.openWindow`),
        openPrivate: t(`local.browser.pageMenu.openPrivate`),
        openImage: t(`local.browser.pageMenu.openImage`),
        search: t(`local.browser.pageMenu.search`, { ...names, text: `{text}` }),
        searchSelection: t(`local.browser.pageMenu.searchSelection`, names),
        searchAt: searchUrl(engine.engine.value, ``),
    };
});
watch(menuWords, (words) => void host.menuWords(words).catch((error: unknown) => console.warn(`browser: the page menu's words were not taken`, error)), { immediate: true });

const act = (asked: LocalBrowserAct): void => void host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));

const omnibox = useTemplateRef<{ focus: () => void }>(`omnibox`);
const agents = useTemplateRef<{ open: () => void; sandboxes: readonly LocalBrowserSandbox[] }>(`agents`);
const dark = useTemplateRef<{ open: () => void }>(`dark`);
const blocker = useTemplateRef<{ open: () => void }>(`blocker`);
const extensionList = useTemplateRef<{ open: () => void }>(`extensionList`);
const star = useTemplateRef<{ toggle: () => Promise<void> }>(`star`);
const stage = useTemplateRef<HTMLElement>(`stage`);

// What was typed stays in the bar until its page answers.
const held = useHeldAddress(computed(() => (active.value === undefined ? undefined : { id: String(active.value.id), url: active.value.url })));
const go = (url: string, newTab: boolean): void => {
    const tab = active.value;
    if (newTab || tab === undefined) {
        act({ do: `open`, url });
    } else {
        held.hold(url, String(tab.id));
        act({ do: `navigate`, id: tab.id, url });
    }
};
const library = useHistoryOverlay(go);
// Another tab picked, or an address gone to, is the page wanted back.
watch([front, () => active.value?.url], () => library.close());

const stands = computed(() => page.value !== undefined && active.value?.crashed !== true && active.value?.trouble === undefined);
// Read as a document, which this page draws: there is no page of the site's.
const isRead = computed(() => stands.value && active.value?.reading !== undefined);
const site = computed(() => (isRead.value ? undefined : page.value?.url));
const hasPage = computed(() => (isPlace.value || (stands.value && !isRead.value)) && !library.shown.value);

// Come to, the browser has the keyboard: the page in front once it is laid, or a new tab's address bar (the watch below).
// Never later, when it may be somebody's who is writing in the chat beside it.
let handing = false;
usePageStage(
    host,
    stage,
    useTemplateRef<HTMLCanvasElement>(`still`),
    hasPage,
    front,
    () => {
        if (handing) {
            handing = false;
            void host.focusPage();
        }
    },
);
// The first sandbox opened has its whole screen to load, and an archive is unpacked first: said once the wait is one.
const ARRIVES_WITHIN_MS = 250;
const arriving = ref(false);
watch(
    () => (isPlace.value || fileIcon.value !== undefined) && state.value?.laid !== front.value,
    (waits, _before, onCleanup) => {
        arriving.value = false;
        if (waits) {
            const late = setTimeout(() => (arriving.value = true), ARRIVES_WITHIN_MS);
            onCleanup(() => clearTimeout(late));
        }
    },
);
// What this page draws where the web page goes, kept until the web page is on screen over it: taken away as History closes,
// or as a new tab sets out for a site, there is a blank to see until that has something to show.
const own = computed(() => {
    if (library.shown.value) {
        return `library`;
    }
    if (isPlace.value) {
        return arriving.value ? `arriving` : undefined;
    }
    if (page.value === undefined) {
        return state.value === undefined ? undefined : isPrivate.value ? `private` : `newTab`;
    }
    if (isRead.value) {
        return `reading`;
    }
    if (stands.value) {
        return arriving.value ? `arriving` : undefined;
    }
    return active.value?.trouble === undefined ? `crashed` : `trouble`;
});
const drawn = shallowRef(own.value);
watch([own, () => state.value?.laid], ([here, laid]) => {
    if (here !== undefined || laid === undefined || laid === (front.value ?? null)) {
        drawn.value = here;
    }
});

const troubles = computed(() => {
    const names = { name: active.value?.title ?? `` };
    return {
        gone: { title: t(`local.browser.trouble.gone`, names), again: true },
        denied: { title: t(`local.browser.trouble.denied`, names), again: true },
        locked: { title: t(`local.browser.trouble.locked`, names), again: false },
        tooLarge: { title: t(`local.browser.trouble.tooLarge`, names), again: false },
        failed: { title: t(`local.browser.trouble.failed`, names), again: true },
    };
});
const trouble = computed(() => (active.value?.trouble === undefined ? undefined : troubles.value[active.value.trouble]));

// Files, folders and archives let go on what this page draws. The page in front hears its own drops, and the app does.
// Anything else dragged here, words to the address bar, is the engine's to let go.
const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useFilesDropped({
    accepts: () => true,
    take: ({ files }) => host.drop(files),
});
const filesOver = ref(false);
// The web page is under this one while a menu hangs over it, and is seen through the place left for it.
const isSeenThrough = computed(() => host.seesThrough === true && hasPage.value && (state.value?.laid ?? undefined) !== undefined);
const ground = computed(() => (drawn.value === undefined ? (isSeenThrough.value ? `transparent` : (state.value?.ground ?? undefined)) : undefined));

const hear = (said: LocalBrowserState): void => {
    if (state.value === undefined) {
        handing = (said.editor ?? undefined) !== undefined || said.tabs.some((tab) => tab.id === said.active && tab.url !== ``);
    }
    state.value = said;
    // A place with no tab left is on a new one; the browser's own window closes with its last instead, before it hears, or
    // is on the sandbox that was open behind it. One with a single tab in it is on its way back to the strip.
    if (said.tabs.length === 0 && (said.editor ?? undefined) === undefined && said.own !== true) {
        act({ do: `open` });
    }
};
// A new tab has the keyboard in the address bar, as in every browser.
watch(
    () => active.value?.id,
    async () => {
        if (active.value?.url === ``) {
            await nextTick();
            omnibox.value?.focus();
        }
    },
);

const tabWords = computed(() => ({
    newTab: t(`browsers.browsers.newTab`),
    runsHere: t(`local.browser.runsHere`),
    streamed: t(`local.browser.streamed`),
}));
const natives = computed(() => new Map((state.value?.native ?? []).map((native) => [nativeTabOf(native, tabWords.value, boxOf(native.sandbox)), native.window])));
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
provideOsBarPanels();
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
        closed: (state.value?.closed ?? []).map(closedOf),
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
            openInSandbox: (listed.url.startsWith(`file:`) ? [] : (agents.value?.sandboxes ?? [])).map((sandbox) => ({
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
// What else is open is asked for as the reader comes to the address bar, and changes nothing while they write.
const elsewhere = shallowRef<readonly LocalBrowserTab[]>([]);
const lookElsewhere = async (): Promise<void> => {
    elsewhere.value = await host.elsewhere();
};
// Their pages in the order of the strips, this window's first: a sandbox's own page is found by the sandbox's name.
const switchable = computed(() =>
    [...pages.value.filter((other) => !other.active), ...elsewhere.value.map((tab) => pageOf(tab, null))]
        .filter((other) => other.url !== ``)
        .map((other) => ({ session: ``, pageId: other.id, url: other.url, title: other.title, favicon: other.favicon })),
);

// None where the engine runs none, and in a private window, which has none in it.
const extensions = shallowRef<readonly LocalBrowserExtension[]>();
const reviewing = shallowRef<StoreExtension>();
// Asked for by the button its store's page has, until that page is left.
const wanted = shallowRef<StoreExtension>();
watch(
    () => page.value?.url,
    () => (wanted.value = undefined),
);
const asked = computed(() => reviewing.value ?? wanted.value);
const offered = computed(() => {
    if (asked.value !== undefined || extensions.value === undefined || isPrivate.value) {
        return asked.value;
    }
    const here = extensionAt(page.value?.url, active.value?.bareStore);
    return extensions.value.some((one) => one.id === here?.id) ? undefined : here;
});
const offerDone = (): void => {
    reviewing.value = undefined;
    wanted.value = undefined;
};

const step = (verb: `back` | `forward` | `reload` | `stop`): void => {
    if (active.value !== undefined) {
        act({ do: verb, id: active.value.id });
    }
};

/* THE KEYBOARD, while this page has it; a web page's own keys are heard by the app, which asks here for what this page draws. */
const SHOWS = {
    address: () => omnibox.value?.focus(),
    history: () => library.open(),
    star: () => void star.value?.toggle(),
    bookmarksBar: toggleBookmarksBar,
    dark: () => void host.darkSite().catch((error: unknown) => console.warn(`browser: this page has nothing to turn dark`, error)),
    window: () => void host.newWindow(),
    privateWindow: () => void host.newWindow({ private: true }),
} as const;
const root = useTemplateRef<HTMLElement>(`root`);
// Where agents ask while a sandbox is in front, whose strip is all there is of this page.
const stripEnd = useTemplateRef<HTMLElement>(`stripEnd`);
const onKey = (event: KeyboardEvent): void => {
    // Its own parts, and what it stands in: a press on empty space leaves the keyboard with the shell around it.
    const { target } = event;
    const here = target instanceof Node && root.value !== null && (root.value.contains(target) || target.contains(root.value));
    const pressed = here && state.value !== undefined ? pressedOf(event, state.value) : undefined;
    if (pressed === undefined) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (`act` in pressed) {
        act(pressed.act);
    } else {
        SHOWS[pressed.show]();
    }
};

// The engine's own menu for this page (reload, save as, inspect) says nothing of the browser drawn in it; a field's, which
// cuts and pastes, is the one that does.
const quietMenu = (event: MouseEvent): void => {
    if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault();
    }
};

/* THE MENU. */
const menuOpen = ref(false);
const menuTrigger = useTemplateRef<HTMLElement>(`menuTrigger`);
// Unknown until the app has said, and drawn as nothing until then.
const isDefault = ref(true);
const readDefault = async (): Promise<void> => {
    isDefault.value = await host.isDefault();
};
// Asked again as the menu goes, for the next time: a row that comes to a menu already open moves what is being pressed.
watch(menuOpen, (open) => {
    if (!open) {
        void readDefault();
    }
});
const defaultFailed = ref<string>();
const makeDefault = async (): Promise<void> => {
    defaultFailed.value = undefined;
    try {
        await host.makeDefault();
        menuOpen.value = false;
    } catch (error) {
        defaultFailed.value = errorMessage(error);
    }
};
const fromMenu = (verb: () => void): void => {
    menuOpen.value = false;
    verb();
};
const MENU_ROW = `flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content transition-colors hover:bg-content/5`;

let stops: readonly (() => void)[] = [];
onMounted(async () => {
    stops = [
        host.onState(hear),
        host.onWanted((what) => SHOWS[what]()),
        host.onExtensions((list) => (extensions.value = list)),
        host.onExtensionWanted((extension) => (wanted.value = extension)),
        host.onRoster((list) => (roster.value = sandboxes ? list : undefined)),
        host.onFilesOver((over) => (filesOver.value = over)),
    ];
    window.addEventListener(`keydown`, onKey, true);
    void readDefault();
    roster.value = sandboxes ? await host.roster() : undefined;
    hear(await host.state());
    extensions.value = await host.extensions();
});
onBeforeUnmount(() => {
    window.removeEventListener(`keydown`, onKey, true);
    stops.forEach((stop) => stop());
});
</script>

<template>
    <div
        ref="root"
        class="flex h-full min-h-0 w-full flex-col overflow-hidden"
        @contextmenu="quietMenu"
        @dragenter="onDragEnter"
        @dragover="(event) => filesOffered(event) && onDragOver(event)"
        @dragleave="onDragLeave"
        @drop="(event) => filesOffered(event) && onDrop(event)"
    >
        <!-- The strip is the window's title bar where the browser is all there is in it (controlsReserve.ts). -->
        <div
            v-if="!isOwn"
            data-window-bar
            class="@container relative flex h-(--bar-height) shrink-0 items-end bg-canvas pt-1"
            :class="docking === undefined ? `` : `pointer-events-none`"
        >
            <BrowserPlaces
                v-if="roster"
                :roster="roster"
                :current="editor?.sandbox"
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
                :active-id="active === undefined ? undefined : String(active.id)"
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
            <StripEnd :roster="roster" :window="sandboxes" @go="(path) => act({ do: `sandbox`, path })" @passwords="host.openPasswords(`kept`)">
                <span ref="stripEnd" class="flex shrink-0 items-center empty:hidden"></span>
            </StripEnd>
        </div>
        <OwnBar v-else-if="isPlace" :title="(editor === undefined ? active?.title : undefined) ?? box?.name ?? ``" :box="box">
            <span ref="stripEnd" class="flex shrink-0 items-center empty:hidden"></span>
            <PutBack @press="act({ do: `putBack` })" />
        </OwnBar>

        <!-- In a window of its own this is the window's bar, held by what the address leaves free at either side of it. -->
        <div v-show="!isPlace" class="view-header flex h-10 shrink-0 items-center gap-0.5 px-2">
            <button
                type="button"
                :class="ui.iconButton({ size: `md`, round: true })"
                :disabled="active?.back !== true"
                :aria-label="t(`browsers.browsers.back`)"
                v-tooltip.bottom="t(`browsers.browsers.back`)"
                @click="step(`back`)"
            >
                <Icon name="arrow-left" class="text-xs" />
            </button>
            <button
                type="button"
                :class="ui.iconButton({ size: `md`, round: true })"
                :disabled="active?.forward !== true"
                :aria-label="t(`browsers.browsers.forward`)"
                v-tooltip.bottom="t(`browsers.browsers.forward`)"
                @click="step(`forward`)"
            >
                <Icon name="arrow-right" class="text-xs" />
            </button>
            <button
                type="button"
                :class="ui.iconButton({ size: `md`, round: true })"
                :disabled="page === undefined"
                :aria-label="active?.loading === true ? t(`ui.action.stop`) : t(`ui.action.reload`)"
                v-tooltip.bottom="active?.loading === true ? t(`ui.action.stop`) : t(`ui.action.reload`)"
                @click="step(active?.loading === true ? `stop` : `reload`)"
            >
                <Icon :name="active?.loading === true ? `times` : `refresh`" class="text-xs" />
            </button>

            <span v-if="isOwn" class="min-w-10 flex-1" aria-hidden="true"></span>
            <Omnibox
                ref="omnibox"
                editable
                :value="held.shown.value ?? addressShown(active?.url ?? ``)"
                :page="page"
                :kind="fileIcon"
                :placeholder="t(`browsers.browsers.addressPlaceholder`)"
                :engine="engine.engine.value"
                :tabs="switchable"
                :places="roster?.sandboxes"
                :marks="marks"
                :offering="false"
                :site-label="t(`browsers.tools.siteInfo`)"
                :copy-label="t(`browsers.browsers.copyAddress`)"
                class="mx-1.5"
                :class="isOwn ? `max-w-2xl flex-8` : `flex-1`"
                @submit="(url) => go(url, false)"
                @focusin="lookElsewhere"
                @switch-tab="(tab) => act({ do: `select`, id: Number(tab.pageId) })"
                @place="(place) => act({ do: `sandbox`, path: sandboxPath(place.id) })"
                @cancel="host.focusPage()"
                @site="pageSite.show"
            >
                <template #end>
                    <button
                        v-if="active?.readable || isRead"
                        type="button"
                        :class="ui.iconButton({ round: true }, `shrink-0`)"
                        :aria-pressed="isRead"
                        :aria-label="t(`local.browser.readingView`)"
                        v-tooltip.bottom="t(`local.browser.readingView`)"
                        @click="active && act({ do: `read`, id: active.id, on: !isRead })"
                    >
                        <Icon name="book" class="text-2xs" :class="isRead ? 'text-link' : ''" />
                    </button>
                    <Teleport :to="stripEnd" :disabled="!isPlace || stripEnd === null">
                        <BrowserAgents
                            v-if="!isPrivate"
                            ref="agents"
                            :host="host"
                            :url="page?.url"
                            :menu="(isPlace ? stripEnd : menuTrigger) ?? undefined"
                        />
                    </Teleport>
                    <BrowserBlocker
                        v-if="state?.blocker"
                        ref="blocker"
                        :host="host"
                        :url="site"
                        :state="state.blocker"
                        :stopped="active?.blocked ?? 0"
                        :menu="menuTrigger ?? undefined"
                    />
                    <BrowserDark
                        ref="dark"
                        :host="host"
                        :url="site"
                        :look="active?.look"
                        :when="state?.dark ?? `never`"
                        :menu="menuTrigger ?? undefined"
                    />
                    <BookmarkStar ref="star" :page="page" />
                </template>
            </Omnibox>
            <span v-if="isOwn" class="min-w-10 flex-1" aria-hidden="true"></span>
            <SiteInfo :tools="pageSite" :secure="page?.url.startsWith(`https:`) === true" :decided="sitePermissions" />

            <BrowserExtensions
                v-if="extensions !== undefined && !isPrivate"
                ref="extensionList"
                :host="host"
                :list="extensions"
                :menu="menuTrigger ?? undefined"
                @go="(url) => go(url, page !== undefined)"
                @review="(extension) => (reviewing = extension)"
            />
            <span v-if="isPrivate" class="mr-1 flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-overlay px-2.5 text-2xs text-content">
                <Icon name="eye-slash" class="text-2xs" />
                {{ t(`local.browser.private`) }}
            </span>
            <button
                ref="menuTrigger"
                type="button"
                :class="ui.iconButton({ on: menuOpen, size: `md`, round: true })"
                aria-haspopup="menu"
                :aria-expanded="menuOpen"
                :aria-label="t(`browsers.browsers.more`)"
                v-tooltip.bottom="menuOpen ? undefined : t(`browsers.browsers.more`)"
                @click="menuOpen = !menuOpen"
            >
                <Icon name="ellipsis" class="rotate-90 text-xs" />
            </button>
            <AnchoredOverlay v-model="menuOpen" :anchor="menuTrigger ?? undefined" side="bottom" cross="end">
                <div class="flex w-60 flex-col gap-0.5 p-1">
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => act({ do: `open` }))">
                        <Icon name="plus" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`browsers.browsers.newTab`) }}</span>
                    </button>
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => host.newWindow())">
                        <Icon name="browsers" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.newWindow`) }}</span>
                    </button>
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => host.newWindow({ private: true }))">
                        <Icon name="eye-slash" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.newPrivateWindow`) }}</span>
                    </button>
                    <LibraryMenuItems :library="library" @done="menuOpen = false" />
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => host.openPasswords(`kept`))">
                        <Icon name="key" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.passwords`) }}</span>
                    </button>
                    <button v-if="!isPrivate" type="button" :class="MENU_ROW" @click="fromMenu(() => host.openPasswords(`import`))">
                        <Icon name="download" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.importPasswords`) }}</span>
                    </button>
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => blocker?.open())">
                        <Icon name="shield" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.blocker.title`) }}</span>
                    </button>
                    <button type="button" :class="MENU_ROW" @click="fromMenu(() => dark?.open())">
                        <Icon name="moon" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.dark.title`) }}</span>
                    </button>
                    <button v-if="!isPrivate" type="button" :class="MENU_ROW" @click="fromMenu(() => agents?.open())">
                        <Icon name="robot" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.agents`) }}</span>
                    </button>
                    <button
                        v-if="extensions !== undefined && !isPrivate"
                        type="button"
                        :class="MENU_ROW"
                        @click="fromMenu(() => extensionList?.open())"
                    >
                        <Icon name="extensions" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.extensions`) }}</span>
                    </button>
                    <button v-if="!isDefault" type="button" :class="MENU_ROW" @click="makeDefault">
                        <Icon name="globe" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.makeDefault`) }}</span>
                    </button>
                    <p v-if="defaultFailed" class="px-2 pb-1 text-2xs text-danger" role="alert">{{ defaultFailed }}</p>
                </div>
            </AnchoredOverlay>
            <PutBack v-if="isOwn" @press="act({ do: `putBack` })" />
        </div>
        <BookmarksBar v-if="bookmarksBarShown && !isPlace && !isOwn" @open="go" />
        <PageAsking v-if="state?.asking" :host="host" :asking="state.asking" />
        <ExtensionOffer v-if="offered" :host="host" :extension="offered" :asked="asked !== undefined" @done="offerDone" />

        <div ref="stage" class="relative min-h-0 flex-1 overflow-hidden bg-canvas" :style="{ background: ground }">
            <BrowserLibrary v-if="drawn === `library`" v-model:mode="library.mode.value" @open="library.pick" @close="library.close" />
            <EmptyState
                v-else-if="drawn === `private`"
                class="absolute inset-0"
                icon="eye-slash"
                :title="t(`local.browser.privateTitle`)"
                :description="t(`local.browser.privateNote`)"
            />
            <LocalNewTab v-else-if="drawn === `newTab`" @open="go" />
            <ReadingView v-else-if="drawn === `reading` && active" :host="host" :tab="active" @open-tab="(url) => act({ do: `open`, url })" />
            <Icon v-else-if="drawn === `arriving`" name="spinner" spin class="absolute inset-0 m-auto text-lg text-subtle" aria-hidden="true" />
            <EmptyState v-else-if="drawn === `trouble` && trouble" class="absolute inset-0" :title="trouble.title">
                <template v-if="trouble.again" #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.reload`)" @click="step(`reload`)" />
                </template>
            </EmptyState>
            <EmptyState v-else-if="drawn === `crashed`" class="absolute inset-0" :title="t(`local.browser.crashed`)">
                <template #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.reload`)" @click="step(`reload`)" />
                </template>
            </EmptyState>
            <!-- What is dropped here opens; over a page in front, which is above it, the page's own say. -->
            <div v-if="dragging || filesOver" class="pointer-events-none absolute inset-2 rounded-sm border-2 border-dashed border-primary-500/60 bg-primary-500/6"></div>
            <CardAhead v-if="host.seesThrough !== true" :covered="hasPage" />
            <canvas ref="still" hidden aria-hidden="true" class="pointer-events-none absolute inset-0 size-full object-cover object-left-top" />
        </div>
        <SendToSandbox v-if="sending" :host="host" :sandbox="sending.sandbox" :tab="sending.tab" @done="sending = undefined" />
    </div>
</template>
