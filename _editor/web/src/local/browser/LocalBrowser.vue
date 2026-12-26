<!-- INTENTIC BROWSER ON THIS COMPUTER: the tabs, the bar and the new tab round a page that runs here, with the
     person's own sign-ins. Drawn from the sandbox browser's own parts, so the two are used
     the same way; the page itself is a webview the app lays over the stage below (usePageStage.ts). One page of it is a
     tile of This computer's, another is all there is in the browser's own window (BrowserWindow.vue).
     Over it stands the strip (strip/BrowserStrip.vue), and under that THE BAR, THE SAME FOR WHATEVER IS IN FRONT (2026-12-25):
     back, forward and reload, the address, then the page's own part (PageBar.vue), then the browser's. A sandbox has all of it,
     as a website does: it has pages to go back through, one that hangs is loaded again, and where it is can be read and
     copied. Nothing in the window moves as one tab gives way to another. What is only of the web's (its adverts, its
     colours, a bookmark, the extensions) is drawn for a website alone. Until then a sandbox had the whole stage, up to the
     strip.
     Drawn in a window taken out of the strip (`state.own`) the bar is that window's own, with the way back at its end. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, EmptyState, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type {
    LocalBrowserAct,
    LocalBrowserExtension,
    LocalBrowserHost,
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
import Omnibox from "../../features/browsers/Omnibox.vue";
import SiteInfo from "../../features/browsers/siteInfo/SiteInfo.vue";
import { filesOffered } from "../../features/workspace/explorer/transfer/dragSource";
import { useFilesDropped } from "../../features/workspace/explorer/transfer/useFilesDropped";
import BrowserAgents from "./agents/BrowserAgents.vue";
import BrowserBlocker from "./BrowserBlocker.vue";
import BrowserDark from "./BrowserDark.vue";
import BrowserExtensions from "./BrowserExtensions.vue";
import { sandboxPath } from "./sandboxPaths";
import CardAhead from "./CardAhead.vue";
import ExtensionOffer from "./ExtensionOffer.vue";
import { extensionAt, type StoreExtension } from "./extensionStores";
import { provideLocalBrowsing } from "./localBrowsing";
import { addressShown, fileIconOf, pageOf, pressedOf, sandboxPressed } from "./localTabs";
import NewTab from "./newTab/NewTab.vue";
import PageAsking from "./PageAsking.vue";
import PageBar from "./PageBar.vue";
import ReadingView from "./reading/ReadingView.vue";
import BrowserStrip from "./strip/BrowserStrip.vue";
import PutBack from "./strip/PutBack.vue";
import { usePageSite } from "./usePageSite";
import { usePageStage } from "./usePageStage";

const { host, sandboxes } = defineProps<{
    host: LocalBrowserHost;
    /** The browser's own window, where the person's sandboxes are opened as tabs and the person is on the strip, not where a
     *  rail beside it holds them. */
    sandboxes?: boolean;
}>();

const t = useT();
const state = shallowRef<LocalBrowserState>();
const isPrivate = computed(() => state.value?.private === true);
const { engine, bookmarks, icons } = provideLocalBrowsing(host, () => isPrivate.value);

const tabs = computed(() => state.value?.tabs ?? []);
const active = computed(() => tabs.value.find((tab) => tab.id === state.value?.active));
// A window with one tab in it, taken out of another's strip.
const isOwn = computed(() => state.value?.own === true);
// What is in front is Intentic's own page, a sandbox or an app of one, and no website: nothing of the web's is about it.
const isDrawn = computed(() => active.value?.drawn !== undefined);
const roster = shallowRef<LocalBrowserRoster>();
// Whose it is, as the address bar has it.
const place = computed(() => {
    const box = roster.value?.sandboxes.find((listed) => listed.id === active.value?.sandbox);
    // Until its page is on screen its title is not the name of any page of it yet.
    const title = state.value?.laid === active.value?.id ? active.value?.title : undefined;
    return isDrawn.value && box !== undefined ? { name: box.name, image: box.image ?? null, page: title } : undefined;
});
const front = computed(() => active.value?.id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, state.value?.active ?? null)));
const page = computed(() => pages.value.find((listed) => listed.active && listed.url !== ``));
// The page, where it is a website's.
const webPage = computed(() => (isDrawn.value ? undefined : page.value));
// What it is of where it is no site's: this computer's own.
const fileIcon = computed(() => (active.value === undefined ? undefined : fileIconOf(active.value)));
const marks = computed(() => pageMarks(bookmarks.nodes.value, pages.value, icons.value));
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
        // Over a sandbox it opens beside it, and the sandbox's own address stays what it is.
        if (tab.drawn === undefined) {
            held.hold(url, String(tab.id));
        }
        act({ do: `navigate`, id: tab.id, url });
    }
};
const library = useHistoryOverlay(go);
// Another tab picked, or an address gone to, is the page wanted back.
watch([front, () => active.value?.url], () => library.close());

const stands = computed(() => page.value !== undefined && active.value?.crashed !== true && active.value?.trouble === undefined);
// Read as a document, which this page draws: there is no page of the site's.
const isRead = computed(() => stands.value && active.value?.reading !== undefined);
const site = computed(() => (isRead.value ? undefined : webPage.value?.url));
const hasPage = computed(() => stands.value && !isRead.value && !library.shown.value);
// Whose the page's own part of the bar is.
const barOf = computed(() => place.value?.name ?? (URL.canParse(page.value?.url ?? ``) ? new URL(page.value?.url ?? ``).host : ``));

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
// A sandbox just opened has its whole screen to load, and an archive is unpacked first: said once the wait is one.
const ARRIVES_WITHIN_MS = 250;
const arriving = ref(false);
watch(
    () => (isDrawn.value || fileIcon.value !== undefined) && state.value?.laid !== front.value,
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
        handing = said.tabs.some((tab) => tab.id === said.active && tab.url !== ``);
    }
    state.value = said;
    // A place with no tab left is on a new one; the browser's own window closes with its last instead, before it hears. One
    // with a single tab in it is on its way back to the strip.
    if (said.tabs.length === 0 && said.own !== true) {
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

// What else is open is asked for as the reader comes to the address bar, and changes nothing while they write.
const elsewhere = shallowRef<readonly LocalBrowserTab[]>([]);
const lookElsewhere = async (): Promise<void> => {
    elsewhere.value = await host.elsewhere();
};
// Their pages in the order of the strips, this window's first. A sandbox is found by its name instead, open or not.
const switchable = computed(() =>
    [...tabs.value.filter((tab) => tab.id !== state.value?.active), ...elsewhere.value]
        .filter((tab) => tab.drawn !== `editor`)
        .map((tab) => pageOf(tab, null))
        .filter((other) => other.url !== ``)
        .map((other) => ({ session: ``, pageId: other.id, url: other.url, title: other.title, favicon: other.favicon })),
);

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
    address: () => omnibox.value?.focus(),
    history: () => library.open(),
    star: () => void star.value?.toggle(),
    bookmarksBar: toggleBookmarksBar,
    dark: () => void host.darkSite().catch((error: unknown) => console.warn(`browser: this page has nothing to turn dark`, error)),
    window: () => void host.newWindow(),
    privateWindow: () => void host.newWindow({ private: true }),
} as const;
const root = useTemplateRef<HTMLElement>(`root`);
const goInto = (id: string): void => act({ do: `sandbox`, path: sandboxPath(id) });
const onKey = (event: KeyboardEvent): void => {
    // Its own parts, and what it stands in: a press on empty space leaves the keyboard with the shell around it.
    const { target } = event;
    const here = target instanceof Node && root.value !== null && (root.value.contains(target) || target.contains(root.value));
    const pressed = here && state.value !== undefined ? pressedOf(event, state.value) : undefined;
    const nth = sandboxPressed(event);
    const box = nth === undefined ? undefined : roster.value?.sandboxes[nth];
    if (pressed === undefined && box === undefined) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (pressed === undefined) {
        goInto(box?.id ?? ``);
    } else if (`act` in pressed) {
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
        <BrowserStrip v-if="!isOwn" :host="host" :state="state" :roster="roster" :sandboxes="agents?.sandboxes ?? []" />

        <!-- In a window of its own this is the window's bar, held by what the address leaves free at either side of it. -->
        <div class="view-header @container/bar flex h-10 shrink-0 items-center gap-0.5 px-2">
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
                :place="place"
                :placeholder="roster?.signedIn ? t(`local.browser.newTab.placeholder`) : t(`browsers.browsers.addressPlaceholder`)"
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
                @place="(found) => goInto(found.id)"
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
                    <BrowserAgents v-if="!isPrivate" ref="agents" :host="host" :url="webPage?.url" :menu="menuTrigger ?? undefined" />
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
                    <BookmarkStar ref="star" :page="webPage" />
                </template>
            </Omnibox>
            <span v-if="isOwn" class="min-w-10 flex-1" aria-hidden="true"></span>
            <SiteInfo :tools="pageSite" :secure="webPage?.url.startsWith(`https:`) === true" :decided="sitePermissions" />

            <PageBar v-if="active" :items="active.bar ?? []" :of="barOf" @press="(item) => active && act({ do: `bar`, id: active.id, item })" />
            <BrowserExtensions
                v-if="extensions !== undefined && !isPrivate"
                :here="!isDrawn"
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
        <BookmarksBar v-if="bookmarksBarShown && !isOwn" @open="go" />
        <PageAsking v-if="state?.asking" :host="host" :asking="state.asking" />
        <ExtensionOffer v-if="offered" :host="host" :extension="offered" :asked="asked !== undefined" @done="offerDone" />

        <div ref="stage" class="relative min-h-0 flex-1 overflow-hidden bg-canvas" :style="{ background: ground }">
            <BrowserLibrary v-if="drawn === `library`" v-model:mode="library.mode.value" @open="library.pick" @close="library.close" />
            <EmptyState
                v-else-if="drawn === `private`"
                class="absolute inset-0"
                icon="eye-slash"
                :title="t(`local.browser.privateTitle`)"
                :line="t(`local.browser.privateNote`)"
            />
            <NewTab v-else-if="drawn === `newTab`" :roster="roster" @open="go" @go="(path) => act({ do: `sandbox`, path })" @pin="(sandbox, pinned) => act({ do: `pinSandbox`, sandbox, pinned })" @dock="act" />
            <ReadingView v-else-if="drawn === `reading` && active" :host="host" :tab="active" @open-tab="(url) => act({ do: `open`, url })" />
            <!-- A sandbox on its way has the wallpaper it was chosen on, which its own page goes on with while it wakes. -->
            <div v-else-if="drawn === `arriving`" class="absolute inset-0 flex items-center justify-center" :class="isDrawn ? `os-desktop` : ``">
                <Icon name="spinner" spin class="text-lg text-subtle" aria-hidden="true" />
            </div>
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
            <!-- Asked for is not there yet: a sandbox takes seconds to come, and until then nothing lies over this. -->
            <CardAhead v-if="host.seesThrough !== true" :covered="hasPage && state?.laid === front" />
            <canvas ref="still" hidden aria-hidden="true" class="pointer-events-none absolute inset-0 size-full object-cover object-left-top" />
        </div>
    </div>
</template>
