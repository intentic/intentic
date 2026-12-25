<!-- INTENTIC BROWSER ON THIS COMPUTER: the tabs, the address bar and the new tab round a web page that runs here, with the
     person's own sign-ins. Drawn from the sandbox browser's own parts, so the two are used
     the same way; the page itself is a webview the app lays over the stage below (usePageStage.ts). One page of it is a
     tile of This computer's, another is all there is in the browser's own window (BrowserWindow.vue), whose strip has the
     person's sandboxes before the tabs. One in front takes the whole stage, up to the strip: the address bar is a web page's. -->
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
import type { StripTab } from "../../features/browsers/stripTab";
import BrowserAgents from "./agents/BrowserAgents.vue";
import SendToSandbox from "./agents/SendToSandbox.vue";
import BrowserBlocker from "./BrowserBlocker.vue";
import BrowserDark from "./BrowserDark.vue";
import BrowserExtensions from "./BrowserExtensions.vue";
import BrowserPlaces from "./places/BrowserPlaces.vue";
import CardAhead from "./CardAhead.vue";
import ExtensionOffer from "./ExtensionOffer.vue";
import { extensionAt, type StoreExtension } from "./extensionStores";
import LocalNewTab from "./LocalNewTab.vue";
import { provideLocalBrowsing } from "./localBrowsing";
import { closedOf, pageOf, placeOnStrip, pressedOf, stripTabOf } from "./localTabs";
import PageAsking from "./PageAsking.vue";
import { usePageSite } from "./usePageSite";
import { usePageStage } from "./usePageStage";

const { host } = defineProps<{
    host: LocalBrowserHost;
    /** The person's sandboxes stand on the strip: the browser's own window, not where a rail beside it holds them. */
    sandboxes?: boolean;
}>();

const t = useT();
const state = shallowRef<LocalBrowserState>();
const isPrivate = computed(() => state.value?.private === true);
const { engine, bookmarks, icons } = provideLocalBrowsing(host, () => isPrivate.value);

const tabs = computed(() => state.value?.tabs ?? []);
const active = computed(() => tabs.value.find((tab) => tab.id === state.value?.active));
const editor = computed(() => state.value?.editor ?? undefined);
// The page in front, a tab's or the sandboxes'.
const front = computed(() => editor.value?.page ?? active.value?.id);
const pages = computed(() => tabs.value.map((tab) => pageOf(tab, state.value?.active ?? null)));
const page = computed(() => pages.value.find((listed) => listed.active && listed.url !== ``));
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

const hasPage = computed(() => (editor.value !== undefined || (page.value !== undefined && active.value?.crashed !== true)) && !library.shown.value);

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
// The first sandbox opened has its whole screen to load, said once the wait is one.
const ARRIVES_WITHIN_MS = 250;
const arriving = ref(false);
watch(
    () => editor.value !== undefined && state.value?.laid !== front.value,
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
    if (editor.value !== undefined) {
        return arriving.value ? `arriving` : undefined;
    }
    if (page.value === undefined) {
        return state.value === undefined ? undefined : isPrivate.value ? `private` : `newTab`;
    }
    return active.value?.crashed === true ? `crashed` : undefined;
});
const drawn = shallowRef(own.value);
watch([own, () => state.value?.laid], ([here, laid]) => {
    if (here !== undefined || laid === undefined || laid === (front.value ?? null)) {
        drawn.value = here;
    }
});

const hear = (said: LocalBrowserState): void => {
    if (state.value === undefined) {
        handing = (said.editor ?? undefined) !== undefined || said.tabs.some((tab) => tab.id === said.active && tab.url !== ``);
    }
    state.value = said;
    // A place with no tab left is on a new one; the browser's own window closes with its last instead, before it hears, or
    // is on the sandbox that was open behind it.
    if (said.tabs.length === 0 && (said.editor ?? undefined) === undefined) {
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

const strip = computed(() => tabs.value.map((tab) => stripTabOf(tab, t(`browsers.browsers.newTab`))));
const idOf = (tab: StripTab): number => Number(tab.id);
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
            copyAddress: () => void writeClipboard(listed.url),
            openInSandbox: (agents.value?.sandboxes ?? []).map((sandbox) => ({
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
const switchable = computed(() =>
    pages.value
        .filter((other) => !other.active && other.url !== ``)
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
    stops = [host.onState(hear), host.onWanted((what) => SHOWS[what]()), host.onExtensions((list) => (extensions.value = list)), host.onExtensionWanted((extension) => (wanted.value = extension))];
    window.addEventListener(`keydown`, onKey, true);
    void readDefault();
    hear(await host.state());
    extensions.value = await host.extensions();
});
onBeforeUnmount(() => {
    window.removeEventListener(`keydown`, onKey, true);
    stops.forEach((stop) => stop());
});
</script>

<template>
    <div ref="root" class="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card" @contextmenu="quietMenu">
        <!-- The strip is the window's title bar where the browser is all there is in it (controlsReserve.ts). -->
        <div data-window-bar class="relative flex h-(--bar-height) shrink-0 items-end bg-canvas pt-1">
            <BrowserPlaces v-if="sandboxes" :host="host" :current="editor?.sandbox" @go="(path) => act({ do: `sandbox`, path })" />
            <LiveTabStrip
                class="min-h-8 min-w-0 flex-1"
                :tabs="strip"
                :active-id="active === undefined ? undefined : String(active.id)"
                :launcher="false"
                :menu-of="menuOf"
                @pick="(tab) => act({ do: `select`, id: idOf(tab) })"
                @close="(tab) => act({ do: `close`, id: idOf(tab) })"
                @quick-open="act({ do: `open` })"
                @move="(tab, to) => act({ do: `move`, id: idOf(tab), to: placeOnStrip(tabs, idOf(tab), to) })"
            >
                <template #end><span ref="stripEnd" class="flex shrink-0 items-center self-stretch px-1 empty:hidden"></span></template>
            </LiveTabStrip>
        </div>

        <div v-show="editor === undefined" class="view-header flex h-10 shrink-0 items-center gap-0.5 px-2">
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

            <Omnibox
                ref="omnibox"
                editable
                :value="held.shown.value ?? active?.url ?? ``"
                :page="page"
                :placeholder="t(`browsers.browsers.addressPlaceholder`)"
                :engine="engine.engine.value"
                :tabs="switchable"
                :marks="marks"
                :offering="false"
                :site-label="t(`browsers.tools.siteInfo`)"
                :copy-label="t(`browsers.browsers.copyAddress`)"
                class="mx-1.5 flex-1"
                @submit="(url) => go(url, false)"
                @switch-tab="(tab) => act({ do: `select`, id: Number(tab.pageId) })"
                @cancel="host.focusPage()"
                @site="pageSite.show"
            >
                <template #end>
                    <Teleport :to="stripEnd" :disabled="editor === undefined || stripEnd === null">
                        <BrowserAgents
                            v-if="!isPrivate"
                            ref="agents"
                            :host="host"
                            :url="page?.url"
                            :menu="(editor === undefined ? menuTrigger : stripEnd) ?? undefined"
                        />
                    </Teleport>
                    <BrowserBlocker
                        v-if="state?.blocker"
                        ref="blocker"
                        :host="host"
                        :url="page?.url"
                        :state="state.blocker"
                        :stopped="active?.blocked ?? 0"
                        :menu="menuTrigger ?? undefined"
                    />
                    <BrowserDark
                        ref="dark"
                        :host="host"
                        :url="page?.url"
                        :look="active?.look"
                        :when="state?.dark ?? `never`"
                        :menu="menuTrigger ?? undefined"
                    />
                    <BookmarkStar ref="star" :page="page" />
                </template>
            </Omnibox>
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
        </div>
        <BookmarksBar v-if="bookmarksBarShown && editor === undefined" @open="go" />
        <PageAsking v-if="state?.asking" :host="host" :asking="state.asking" />
        <ExtensionOffer v-if="offered" :host="host" :extension="offered" :asked="asked !== undefined" @done="offerDone" />

        <div ref="stage" class="relative min-h-0 flex-1 overflow-hidden bg-canvas" :style="{ background: drawn === undefined ? (state?.ground ?? undefined) : undefined }">
            <BrowserLibrary v-if="drawn === `library`" v-model:mode="library.mode.value" @open="library.pick" @close="library.close" />
            <EmptyState
                v-else-if="drawn === `private`"
                class="absolute inset-0"
                icon="eye-slash"
                :title="t(`local.browser.privateTitle`)"
                :description="t(`local.browser.privateNote`)"
            />
            <LocalNewTab v-else-if="drawn === `newTab`" @open="go" />
            <Icon v-else-if="drawn === `arriving`" name="spinner" spin class="absolute inset-0 m-auto text-lg text-subtle" aria-hidden="true" />
            <EmptyState v-else-if="drawn === `crashed`" class="absolute inset-0" :title="t(`local.browser.crashed`)">
                <template #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.reload`)" @click="step(`reload`)" />
                </template>
            </EmptyState>
            <CardAhead :covered="hasPage" />
            <canvas ref="still" hidden aria-hidden="true" class="pointer-events-none absolute inset-0 size-full object-cover object-left-top" />
        </div>
        <SendToSandbox v-if="sending" :host="host" :sandbox="sending.sandbox" :tab="sending.tab" @done="sending = undefined" />
    </div>
</template>
