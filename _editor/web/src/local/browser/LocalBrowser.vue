<!-- INTENTIC BROWSER ON THIS COMPUTER: the tabs, the bar and the new tab round a page that runs here, with the
     person's own sign-ins. Drawn from the sandbox browser's own parts, so the two are used
     the same way; the page itself is a webview the app lays over the stage below (split/BrowserStage.vue), which can have two
     or three of them side by side. One page of it is a
     tile of This computer's, another is all there is in the browser's own window (BrowserWindow.vue).
     Over it stands the strip (strip/BrowserStrip.vue), and under that THE BAR, THE SAME FOR WHATEVER IS IN FRONT (2026-12-25):
     back, forward and reload, the address, then the page's own part (bar/PageBar.vue), then the browser's. A sandbox has all of it,
     as a website does: it has pages to go back through, one that hangs is loaded again, and where it is can be read and
     copied. What is only of the web's (its adverts, its
     colours, the extensions) is drawn for a website alone. Until then a sandbox had the whole stage, up to the
     strip. Of tabs side by side it is about the one the keyboard is in.
     WHERE IT HAS NOTHING TO SAY IT IS FOLDED INTO THE TAB IN FRONT (2026-12-29, fold/useFold.ts): over a game, an app or a
     pinned site, and over any website by hand. A press on that tab has it back, and it stays as it was left.
     THE MIDDLE IS A SANDBOX'S WHERE IT HAS SOMETHING FOR IT (2026-12-28, bar/PageCentre.vue): its address is its name, which
     needs little of a bar that has nothing else in it, and its search was a row of its own over every page. Written in, the
     address has the room back. -->
<script setup lang="ts">
import { oneLine } from "@intentic/base/one-line";
import { passedOn } from "@intentic/base/tracking";
import { AnchoredOverlay, DropZone, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserBarSaid,
    LocalBrowserExtension,
    LocalBrowserHost,
    LocalBrowserRoster,
    LocalBrowserSandbox,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../app/environments/localHost";
import { useHeldAddress } from "../../features/browsers/heldAddress";
import { pageMarks } from "../../features/browsers/bookmarks/bookmarkTree";
import { provideSiteIcons } from "../../features/browsers/siteInfo/siteIcons";
import { engineName, searchUrl } from "../../features/browsers/omnibox/engines";
import Omnibox from "../../features/browsers/Omnibox.vue";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";
import SiteInfo from "../../features/browsers/siteInfo/SiteInfo.vue";
import { filesOffered } from "../../features/workspace/explorer/transfer/dragSource";
import { useFilesDropped } from "../../features/workspace/explorer/transfer/useFilesDropped";
import AccountPill from "./accounts/AccountPill.vue";
import { accountFaces } from "./accounts/accountMark";
import BrowserAccounts from "./accounts/BrowserAccounts.vue";
import BrowserAgents from "./agents/BrowserAgents.vue";
import BrowserBlocker from "./BrowserBlocker.vue";
import { browserCommands } from "./browserCommands";
import BrowserDark from "./BrowserDark.vue";
import BrowserVideo from "./BrowserVideo.vue";
import RoomOver from "./desk/RoomOver.vue";
import { provideDesk } from "./desk/useDesk";
import BrowserExtensions from "./BrowserExtensions.vue";
import BrowserDownloads from "./downloads/BrowserDownloads.vue";
import { sendPlaces } from "./downloads/localDownloads";
import { sandboxPath } from "./sandboxPaths";
import ExtensionOffer from "./ExtensionOffer.vue";
import { extensionAt, type StoreExtension } from "./extensionStores";
import HistoryPanel from "./history/HistoryPanel.vue";
import { provideLocalBrowsing } from "./localBrowsing";
import { addressShown, fileIconOf, pageOf, pressedOf, programIconOf, sandboxPressed } from "./localTabs";
import PageAsking from "./PageAsking.vue";
import PageBusy from "./PageBusy.vue";
import PageHiding from "./PageHiding.vue";
import PageLine from "./PageLine.vue";
import PageLogin from "./PageLogin.vue";
import PageRestart from "./PageRestart.vue";
import PageSharing from "./PageSharing.vue";
import PagePrinting from "./print/PagePrinting.vue";
import { isWritingHere, underOf } from "./bar/barKeys";
import { roomAfter } from "./bar/barLayout";
import { useHeldBar } from "./bar/heldBar";
import PageBar from "./bar/PageBar.vue";
import PageCentre from "./bar/PageCentre.vue";
import BrowserStage from "./split/BrowserStage.vue";
import { useTabCarry } from "./split/useTabCarry";
import { useFold } from "./fold/useFold";
import { useOpening } from "./opener/useOpening";
import BrowserStrip from "./strip/BrowserStrip.vue";
import BrowserTranslate from "./translate/BrowserTranslate.vue";
import { canTranslate } from "./translate/translator";
import { usePageSite } from "./usePageSite";
import SearchEngineRow from "./SearchEngineRow.vue";
import { useSwitchable } from "./useSwitchable";

const { host, sandboxes } = defineProps<{
    host: LocalBrowserHost;
    /** The browser's own window, where the person's sandboxes are opened as tabs and the person is on the strip, not where a
     *  rail beside it holds them. */
    sandboxes?: boolean;
}>();

/** As much of a tab's name as a row over the page has room for. */
const NAME_MOST = 60;

const t = useT();
const state = shallowRef<LocalBrowserState>();
const isPrivate = computed(() => state.value?.private === true);
const { engine, icons } = provideLocalBrowsing(host, () => isPrivate.value);

const tabs = computed(() => state.value?.tabs ?? []);
const active = computed(() => tabs.value.find((tab) => tab.id === state.value?.active));
// What is in front is Intentic's own page, a sandbox or an app of one, or a window that is no page at all, and no website:
// nothing of the web's is about it.
const isDrawn = computed(() => active.value?.drawn !== undefined || active.value?.program !== undefined);
// Who it is signed in as, where that is another account than the person's usual one.
const account = computed(() => state.value?.accounts?.find((held) => held.id === active.value?.account));
const accountFace = computed(() => accountFaces(state.value?.accounts).get(account.value?.id ?? 0));
const accounts = useTemplateRef<InstanceType<typeof BrowserAccounts>>(`accounts`);
const roster = shallowRef<LocalBrowserRoster>();
const box = computed(() => roster.value?.sandboxes.find((listed) => listed.id === active.value?.sandbox));
// Whose it is, as the address bar has it.
const place = computed(() => {
    const tab = active.value;
    if (tab === undefined || !isDrawn.value) {
        return undefined;
    }
    if (box.value === undefined) {
        // What fills the tab where that is no page goes by its own name: there is no address of it to read.
        const name = tab.title ?? ``;
        return tab.program === undefined ? undefined : { name, image: null };
    }
    // Until its page is on screen its title is not the name of any page of it yet.
    const isThere = tab.program !== undefined || state.value?.laid.includes(tab.id) === true;
    return { name: box.value.name, image: box.value.image ?? null, page: isThere ? tab.title : undefined };
});
const front = computed(() => active.value?.id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, state.value?.active ?? null)));
const page = computed(() => pages.value.find((listed) => listed.active && listed.url !== `` && active.value?.program === undefined));
// The page, where it is a website's.
const webPage = computed(() => (isDrawn.value ? undefined : page.value));
// What it is of where it is no site's nor a sandbox's: this computer's own.
const ownIcon = computed(() =>
    active.value === undefined || box.value !== undefined ? undefined : (fileIconOf(active.value) ?? programIconOf(active.value)),
);
// As it is sent to somebody, on a site trackers are kept out of.
const passes = computed(() => (webPage.value !== undefined && state.value?.blocker?.here === true ? passedOn(webPage.value.url) : undefined));
const busy = computed(() => state.value?.busy);
const busyName = computed(() => {
    const tab = tabs.value.find(({ id }) => id === busy.value?.tab);
    return oneLine(tab?.title ?? siteName(tab?.url) ?? ``, NAME_MOST);
});
const marks = computed(() => pageMarks([], pages.value, icons.value));
provideSiteIcons(computed(() => marks.value.icons));
const pageSite = usePageSite(
    host,
    computed(() => webPage.value?.url),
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
        openAs: t(`local.browser.pageMenu.openAs`, { account: `{account}` }),
        openUsual: t(`local.browser.pageMenu.openUsual`),
        openOther: t(`local.browser.pageMenu.openOther`),
        usual: t(`local.browser.accounts.usual`),
        hide: t(`local.browser.pageMenu.hide`),
    };
});
watch(
    menuWords,
    (words) => void host.menuWords(words).catch((error: unknown) => console.warn(`browser: the page menu's words were not taken`, error)),
    { immediate: true },
);

const done = (asked: LocalBrowserAct): Promise<void> => host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));
const act = (asked: LocalBrowserAct): void => void done(asked);

const omnibox = useTemplateRef<{ focus: () => void }>(`omnibox`);
const agents = useTemplateRef<{
    open: () => void;
    turn: (on: boolean) => Promise<void>;
    isOn: boolean;
    sandboxes: readonly LocalBrowserSandbox[];
}>(`agents`);
const translate = useTemplateRef<{ open: () => void; isListed: boolean }>(`translate`);
const translation = computed(() => (canTranslate() ? state.value?.translation : undefined));
const downloads = useTemplateRef<{ open: () => void; isListed: boolean; newest: number }>(`downloads`);
const history = useTemplateRef<{ toggle: () => void }>(`history`);
const stage = useTemplateRef<InstanceType<typeof BrowserStage>>(`stage`);

// What was typed stays in the bar until its page answers.
const held = useHeldAddress(computed(() => (active.value === undefined ? undefined : { id: String(active.value.id), url: active.value.url })));
const go = (url: string, newTab: boolean): void => {
    const tab = active.value;
    fold.close();
    if (newTab || tab === undefined || tab.program !== undefined) {
        act({ do: `open`, url });
    } else {
        // Over a sandbox it opens beside it, and the sandbox's own address stays what it is.
        if (tab.drawn === undefined) {
            held.hold(url, String(tab.id));
        }
        act({ do: `navigate`, id: tab.id, url });
    }
};

const stands = computed(() => page.value !== undefined && active.value?.crashed !== true && active.value?.trouble === undefined);
// Read as a document, which this page draws: there is no page of the site's.
const isRead = computed(() => stands.value && active.value?.reading !== undefined);
const site = computed(() => (isRead.value ? undefined : webPage.value?.url));
// Whose the page's own part of the bar is.
const root = useTemplateRef<HTMLElement>(`root`);
const barOf = computed(() => place.value?.name ?? (URL.canParse(page.value?.url ?? ``) ? new URL(page.value?.url ?? ``).host : ``));

/* THE PAGE'S OWN PART OF THE BAR. */
const pageBar = useHeldBar(active);
const centre = computed(() => (isDrawn.value ? pageBar.value.items.find((item) => item.centre === true) : undefined));
const after = computed(() => pageBar.value.items.filter((item) => item !== centre.value));
const middle = useTemplateRef<InstanceType<typeof PageCentre>>(`middle`);
// The address is being written, and has the middle's room.
const isAddressing = ref(false);
const isAddress = ({ target }: FocusEvent): boolean => target instanceof HTMLInputElement;
const row = useTemplateRef<HTMLElement>(`row`);
const barWidth = ref(0);
const barHeight = ref(0);
const rowSizes = new ResizeObserver(() => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    barWidth.value = (row.value?.clientWidth ?? 0) / rem;
    barHeight.value = row.value?.offsetHeight ?? 0;
});
onMounted(() => row.value !== null && rowSizes.observe(row.value));
onBeforeUnmount(() => rowSizes.disconnect());
const room = computed(() => roomAfter(barWidth.value, { hasCentre: centre.value !== undefined, isSite: !isDrawn.value }));
const inBar = (item: string, said?: LocalBrowserBarSaid, from?: Element): void => {
    const id = active.value?.id;
    if (id === undefined) {
        return;
    }
    const under = from === undefined ? undefined : underOf(from, root.value?.querySelector(`[data-pane="${id}"]`));
    act({ do: `bar`, id, item, ...(said === undefined ? {} : { said }), ...(under === undefined ? {} : { under }) });
};
// Asked for by the page, a key of its own pressed: the app brings the keyboard here once this page has said yes.
const intoField = (): void => {
    if (centre.value?.field !== undefined && !isWritingHere()) {
        inBar(centre.value.id, { is: `keys` });
        middle.value?.focus();
    }
};

/* THE BAR AWAY, in the tab in front. */
const fold = useFold(host, () => state.value, { root, bar: row, news: () => downloads.value?.newest ?? 0 });
const { isFolded, isLent: isBarLent, isSliding: isBarSliding } = fold;
// The arrow the tab in front has for it: always while it is away, and where a press there had it back.
const arrow = computed(() => {
    if (!isFolded.value) {
        return state.value?.fold === false && state.value.foldArrow === true ? { open: true } : undefined;
    }
    return { open: isBarLent.value, news: fold.hasNews.value ? t(`browsers.tools.downloads`) : undefined };
});
const onArrow = (): void => {
    if (isBarLent.value) {
        fold.toPage();
    } else if (active.value !== undefined) {
        void done({ do: `fold`, id: active.value.id, on: !isFolded.value }).then(() => host.focusPage());
    }
};
// Only over a page this one is seen through: over another there is a hole as large as the bar, from its first frame to its last.
const slides = computed(() => host.seesThrough === true && active.value?.program === undefined);
const barPlace = computed(() => {
    if (!isFolded.value || isBarLent.value) {
        return ``;
    }
    const away = `invisible absolute inset-x-0 top-(--browser-row) z-10`;
    if (!isBarSliding.value) {
        return away;
    }
    // Else it is seen until the page is back over it.
    return `${away} ${slides.value ? `-translate-y-full transition-[translate,visibility] duration-150` : `transition-[visibility] delay-100 duration-0`}`;
});
// Lent, it has its room already, whether the app has it folded or by then there.
const stageBar = computed(() => ({ bar: isBarLent.value ? 0 : barHeight.value, folded: isFolded.value }));

// Come to, the browser has the keyboard: the page in front once it is laid, or a new tab's address bar (the watch below).
// Never later, when it may be somebody's who is writing in the chat beside it.
let handing = false;
const onLaid = (id: number): void => {
    if (handing && id === front.value) {
        handing = false;
        void host.focusPage();
    }
};

/* A TAB DRAGGED OFF THE STRIP. */
const { carried, joining, carrier } = useTabCarry(() => stage.value?.landing, act);
/* WHAT THE + AND THE HISTORY OPEN, by itself or beside what is in front. */
const strip = useTemplateRef<InstanceType<typeof BrowserStrip>>(`strip`);
const opening = useOpening({ act: done, front: active, carried, landing: () => stage.value?.landing });
const { aimed } = opening;

// Files, folders and archives let go on what this page draws. The page in front hears its own drops, and the app does.
// Anything else dragged here, words to the address bar, is the engine's to let go.
const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useFilesDropped({
    accepts: () => true,
    take: ({ files }) => host.drop(files),
});
const filesOver = ref(false);

const hear = (said: LocalBrowserState): void => {
    if (state.value === undefined) {
        handing = said.tabs.some((tab) => tab.id === said.active && tab.url !== ``);
    }
    state.value = said;
    // A place with no tab left is on a new one; the browser's own window closes with its last instead, before it hears.
    if (said.tabs.length === 0) {
        act({ do: `open` });
    }
};
/* INTENTIC OS'S DESKTOP, and the assistant on it or over what is in front. */
const desk = provideDesk(host, () => state.value, { act, go, more: () => strip.value?.openNew(), bar: () => row.value });
const { isOver: isRoomOver } = desk;

// A new tab has the keyboard in the address bar, as in every browser; the desktop has it where the assistant is written to.
watch(
    () => active.value?.id,
    async () => {
        if (active.value?.url === `` && !desk.isAwaited()) {
            await nextTick();
            omnibox.value?.focus();
        }
    },
);

const { switchable, look: lookElsewhere } = useSwitchable(host, () => state.value);

// None where the engine runs none, and in a private window, which has none in it.
const extensions = shallowRef<readonly LocalBrowserExtension[]>();
const reviewing = shallowRef<StoreExtension>();
// Asked for by the button its store's page has, until that page is left.
const wanted = shallowRef<StoreExtension>();
watch(
    () => webPage.value?.url,
    () => (wanted.value = undefined),
);
const asked = computed(() => reviewing.value ?? wanted.value);
const offered = computed(() => {
    if (asked.value !== undefined || extensions.value === undefined || isPrivate.value) {
        return asked.value;
    }
    const here = extensionAt(webPage.value?.url, active.value?.bareStore);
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
    newTab: () => strip.value?.openNew(),
    address: () => fold.withBar(() => omnibox.value?.focus()),
    history: () => fold.withBar(() => history.value?.toggle()),
    // Once what the app said with it is drawn, the field among it.
    find: () => void nextTick(() => front.value !== undefined && stage.value?.focusFind(front.value)),
    dark: () => void host.darkSite().catch((error: unknown) => console.warn(`browser: this page has nothing to turn dark`, error)),
    downloads: () => fold.withBar(() => downloads.value?.open()),
    field: intoField,
    window: () => void host.newWindow(),
    privateWindow: () => void host.newWindow({ private: true }),
    ...desk.shows,
} as const;
const video = useTemplateRef<{ open: () => void }>(`video`);
const commands = computed(() => {
    const { takesAccounts, h264 } = state.value ?? {};
    return browserCommands(t, state.value, {
        act,
        toPage: (told) => void done(told).then(() => host.focusPage()),
        newWindow: (isPrivateOne) => void host.newWindow({ private: isPrivateOne }),
        history: SHOWS.history,
        passwords: (view) => void host.openPasswords(view),
        translate: translate.value?.isListed === true ? () => fold.withBar(() => translate.value?.open()) : undefined,
        downloads: downloads.value?.isListed === true ? SHOWS.downloads : undefined,
        accounts: takesAccounts === true ? () => fold.withBar(() => accounts.value?.open()) : undefined,
        video: h264 === undefined ? undefined : () => fold.withBar(() => video.value?.open()),
    });
});
const goInto = (id: string): void => act({ do: `sandbox`, path: sandboxPath(id) });
const onKey = (event: KeyboardEvent): void => {
    // Its own parts, and what it stands in: a press on empty space leaves the keyboard with the shell around it. What the +
    // lists is one of its parts too, though it hangs off the body.
    const { target } = event;
    const isOurs = target instanceof Element && target.closest(`[data-opener]`) !== null;
    const here = isOurs || (target instanceof Node && root.value !== null && (root.value.contains(target) || target.contains(root.value)));
    const pressed = here && state.value !== undefined ? pressedOf(event, state.value) : undefined;
    const nth = sandboxPressed(event);
    const wantedBox = nth === undefined ? undefined : roster.value?.sandboxes[nth];
    if (pressed === undefined && wantedBox === undefined) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (pressed === undefined) {
        goInto(wantedBox?.id ?? ``);
    } else if (`act` in pressed) {
        if (pressed.act.do === `find` && target instanceof Element && target.closest(`[data-find-bar]`) !== null) {
            SHOWS.find();
            return;
        }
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
const fromMenu = (verb: () => void): void => {
    menuOpen.value = false;
    verb();
};

let stops: readonly (() => void)[] = [];
onMounted(async () => {
    stops = [
        host.onState(hear),
        host.onWanted((what) => {
            if (!(what in desk.shows)) {
                desk.leave();
            }
            SHOWS[what]();
        }),
        host.onExtensions((list) => (extensions.value = list)),
        host.onExtensionWanted((extension) => (wanted.value = extension)),
        host.onRoster((list) => (roster.value = sandboxes ? list : undefined)),
        host.onFilesOver((over) => (filesOver.value = over)),
    ];
    window.addEventListener(`keydown`, onKey, true);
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
    <!-- CEF places the page on whole logical pixels (windows.rs, placed). Round each row before layout so the strip,
         address bar and find bar end on that same grid even at 2×, where 83.6px paints to 167 but the page starts at 168. -->
    <div
        ref="root"
        class="relative flex h-full min-h-0 w-full flex-col overflow-hidden [--browser-row:round(var(--bar-height),1px)]"
        @contextmenu="quietMenu"
        @dragenter="onDragEnter"
        @dragover="(event) => filesOffered(event) && onDragOver(event)"
        @dragleave="onDragLeave"
        @drop="(event) => filesOffered(event) && onDrop(event)"
    >
        <BrowserStrip
            ref="strip"
            :host="host"
            :state="state"
            :roster="roster"
            :sandboxes="agents?.sandboxes ?? []"
            :carrier="carrier"
            :marks="marks"
            :commands="commands"
            :thing-carrier="opening.carrier"
            :folded="arrow"
            class="z-20"
            @bar="onArrow"
            @open="opening.open"
            @aim="opening.aim"
            @name-account="(wanted) => fold.withBar(() => accounts?.ask(wanted))"
        />

        <!-- With a middle, the address and what stands after it have half of the rest each, and either gives way to the other's
             controls before the middle leaves the centre. -->
        <div
            ref="row"
            class="view-header @container/bar h-[round(2.5rem,1px)] shrink-0 items-center gap-0.5 px-2"
            :class="[
                centre === undefined || isAddressing ? `flex` : `grid grid-cols-[minmax(15rem,1fr)_minmax(8rem,24rem)_minmax(max-content,1fr)]`,
                barPlace,
            ]"
            :data-over-page="isFolded && !isBarLent && slides ? `` : undefined"
        >
            <div class="flex min-w-0 flex-1 items-center gap-0.5">
                <button
                    type="button"
                    :class="ui.iconButton({ size: `md`, round: true })"
                    :disabled="active?.back !== true && active?.returns !== true"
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

                <Omnibox
                    ref="omnibox"
                    editable
                    :value="held.shown.value ?? (active?.program === undefined ? addressShown(active?.url ?? ``) : ``)"
                    :passes="passes"
                    :page="page"
                    line-elsewhere
                    :unproven="active?.unproven"
                    :dangerous="active?.dangerous"
                    :kind="ownIcon"
                    :place="place"
                    :placeholder="
                        roster?.signedIn && (state?.screen !== true || roster.sandboxes.length > 1)
                            ? t(`local.browser.newTab.placeholder`)
                            : t(`browsers.browsers.addressPlaceholder`)
                    "
                    :engine="engine.engine.value"
                    :tabs="switchable"
                    :places="roster?.sandboxes"
                    :commands="commands"
                    returning
                    :marks="marks"
                    :offering="false"
                    :site-label="t(`browsers.tools.siteInfo`)"
                    :copy-label="t(`browsers.browsers.copyAddress`)"
                    class="mx-1.5 flex-1"
                    @submit="(url) => go(url, false)"
                    @focusin="
                        (event: FocusEvent) => {
                            isAddressing = isAddress(event);
                            lookElsewhere();
                        }
                    "
                    @focusout="isAddressing = false"
                    @switch-tab="(tab) => opening.goTo(Number(tab.pageId))"
                    @place="(found) => goInto(found.id)"
                    @command="({ id }) => commands.find((one) => one.id === id)?.run()"
                    @cancel="fold.toPage"
                    @site="pageSite.show"
                >
                    <template v-if="accountFace" #start>
                        <AccountPill :account="accountFace" />
                    </template>
                    <template #end>
                        <button
                            v-if="active?.zoom !== undefined"
                            type="button"
                            :class="
                                ui.textButton(
                                    { tone: `quiet`, size: `xs`, flush: true },
                                    `h-6 shrink-0 rounded-full px-2 tabular-nums hover:bg-overlay`,
                                )
                            "
                            :aria-label="t(`local.browser.resetZoom`)"
                            v-tooltip.bottom="t(`local.browser.resetZoom`)"
                            @click="act({ do: `resetZoom`, id: active.id })"
                        >
                            {{ active.zoom }}%
                        </button>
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
                        <BrowserTranslate
                            v-if="translation"
                            ref="translate"
                            :host="host"
                            :tab="site === undefined ? undefined : active?.id"
                            :state="translation"
                            :menu="menuTrigger ?? undefined"
                        />
                        <BrowserAgents
                            v-if="!isPrivate"
                            ref="agents"
                            :host="host"
                            :url="webPage?.url"
                            :account="account"
                            :menu="menuTrigger ?? undefined"
                        />
                        <BrowserBlocker
                            v-if="state?.blocker"
                            :host="host"
                            :url="site"
                            :state="state.blocker"
                            :hides="state.hides"
                            :stopped="active?.blocked ?? 0"
                            :refused="active?.refused === true"
                            @hide="(how) => active && act({ do: `hide`, id: active.id, how })"
                        />
                        <BrowserDark :host="host" :url="site" :look="active?.look" :when="state?.dark ?? `never`" />
                    </template>
                </Omnibox>
                <SiteInfo
                    :tools="pageSite"
                    :secure="webPage?.url.startsWith(`https:`) === true && active?.unproven !== true"
                    :dangerous="active?.dangerous"
                    :decided="sitePermissions"
                    :clears="account === undefined ? undefined : t(`local.browser.accounts.clears`, { name: account.name })"
                />
            </div>
            <!-- Kept while the address is written, with what is in it. -->
            <div v-if="centre && active" v-show="!isAddressing" class="mx-1.5 min-w-0">
                <PageCentre
                    ref="middle"
                    :key="`${active.id} ${centre.id}`"
                    :item="centre"
                    :gone="pageBar.gone"
                    @press="(from) => centre && inBar(centre.id, undefined, from)"
                    @say="(said) => centre && inBar(centre.id, said)"
                    @leave="host.focusPage()"
                />
            </div>

            <div class="flex min-w-0 shrink-0 items-center justify-end gap-0.5">
                <PageBar
                    v-if="active"
                    :items="after"
                    :of="barOf"
                    :room="room"
                    :site="!isDrawn"
                    :gone="pageBar.gone"
                    @press="(item, from) => inBar(item, undefined, from)"
                    @choose="(item, choice) => inBar(item, { is: `choice`, choice })"
                />
                <BrowserExtensions
                    v-if="!isPrivate"
                    :here="!isDrawn"
                    :host="host"
                    :list="extensions"
                    :own="agents?.isOn ?? true"
                    @go="(url) => go(url, page !== undefined)"
                    @review="(extension) => (reviewing = extension)"
                    @own="agents?.open()"
                    @turn-own="(on) => agents?.turn(on)"
                />
                <BrowserDownloads
                    ref="downloads"
                    :host="host"
                    :closed="isPrivate"
                    :places="sendPlaces(roster?.sandboxes ?? [], agents?.sandboxes ?? [])"
                    :menu="menuTrigger ?? undefined"
                />
                <!-- On a screen the strip says it, by what goes back from them. -->
                <span
                    v-if="isPrivate && state?.screen !== true"
                    class="mr-1 flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-overlay px-2.5 text-2xs text-content"
                >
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
                        <button
                            v-for="one in commands.filter(({ listed }) => listed)"
                            :key="one.id"
                            type="button"
                            :class="ui.menuRow()"
                            @click="fromMenu(one.run)"
                        >
                            <Icon :name="one.icon" class="shrink-0 text-2xs text-muted" />
                            <span class="min-w-0 flex-1 truncate">{{ one.name }}</span>
                        </button>
                        <SearchEngineRow />
                    </div>
                </AnchoredOverlay>
                <HistoryPanel
                    ref="history"
                    :host="host"
                    :state="state"
                    :anchor="menuTrigger"
                    :bar="strip?.bar"
                    :carrier="opening.carrier"
                    @open="opening.open"
                    @aim="opening.aim"
                />
                <BrowserVideo v-if="state?.h264" ref="video" :host="host" :video="state.h264" :menu="menuTrigger ?? undefined" />
                <BrowserAccounts
                    v-if="state?.takesAccounts"
                    ref="accounts"
                    :host="host"
                    :accounts="state.accounts ?? []"
                    :menu="menuTrigger ?? undefined"
                />
            </div>
        </div>
        <PageBusy v-if="busy" :key="busy.tab" :busy="busy" :name="busyName" :act="act" />
        <PageHiding v-if="active && state?.hides?.picking !== undefined" :tab="active.id" :picking="state.hides.picking" :act="act" />
        <PageAsking v-if="state?.asking" :host="host" :asking="state.asking" />
        <PageLogin v-if="state?.login" :key="state.login.id" :host="host" :login="state.login" />
        <PageRestart v-if="state?.restartPlays" :host="host" />
        <PageSharing v-for="one in state?.sharing ?? []" :key="one.tab" :host="host" :sharing="one" />
        <ExtensionOffer v-if="offered" :host="host" :extension="offered" :asked="asked !== undefined" @done="offerDone" />

        <PageLine :tabs="stage?.tabs ?? []" :shares="stage?.shares ?? []" />
        <BrowserStage
            ref="stage"
            :host="host"
            :state="state"
            :roster="roster"
            :act="done"
            :carried="carried"
            :joining="joining"
            :aimed="aimed"
            :bar="stageBar"
            @go="go"
            @laid="onLaid"
        >
            <!-- What is dropped here opens; over a page in front, which is above it, the page's own say. -->
            <DropZone v-if="dragging || filesOver" />
            <PagePrinting :host="host" :printing="state?.printing" />
            <RoomOver v-if="isRoomOver" :roster="roster" @leave="desk.leave" />
        </BrowserStage>
    </div>
</template>
