<script lang="ts">
import { loadChunk } from "@intentic/ui";
import { defineAsyncComponent } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import ExtensionsBrowseOutline from "./ExtensionsBrowseOutline.vue";
import ExtensionsInstalledOutline from "./ExtensionsInstalledOutline.vue";

// The tab strip, its verbs and the filter are this section's frame, so the hub imports this file as it is and they are
// drawn for real while a list's code is on its way; each list is a chunk of its own (lazySection.ts), waited for in the
// shape its own first read draws. Module scope, so a list drawn once draws at once from then on.
const ExtensionsInstalled = lazySection(`ExtensionsInstalled`, () => import("./ExtensionsInstalled.vue"), ExtensionsInstalledOutline);
const ExtensionsBrowse = lazySection(`ExtensionsBrowse`, () => import("./ExtensionsBrowse.vue"), ExtensionsBrowseOutline);
// Opened by a verb, so fetched when first opened rather than with the frame.
const NewExtensionDialog = defineAsyncComponent(() => loadChunk(() => import("./NewExtensionDialog.vue")));
</script>

<script setup lang="ts">
import { Button, ContextMenu, ui, FilterBar, type NoticeModel, NoticeStack, SegmentedControl, vAction, useRemembered } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { storedValue, storeValue } from "../../../app/storage/browserStorage";
import { useExtensionList } from "../../extensions/useExtensionList";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { useRegistry } from "../../extensions/useRegistry";
import { reloadExtensions } from "../../../extension-host/useExtensionHost";
import { dismissOperation, useOperations } from "../../../workbench/operations/operations";
import { listingsToAdd, toListing } from "../../../models/sandbox/discoverListing";
import { extensionsOwed } from "../../extensions/extensionsOwed";
import { openEntryOf } from "./extensionRoute";
import { endedNotice, ROWS, SECTION } from "./extensionWork";
import { INSTALLS, installNotice, installsInFlight, listingOf } from "./installsInFlight";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import AccessNote from "../../../components/access/AccessNote.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The sandbox hub's Extensions section, laid out as the Connections page is, less the rail the hub already provides:
// what is here and what could be added as tabs, with the section's one Add at the strip's end, and an entry picked from
// either list opened as its own page in the list's place, with the way back named after the list (`?ext=`). Both lists
// are tiles in one grid under the same purposes, and an extension wears one name and one description in both, so the
// section reads as one catalog in two halves: Installed what is here, each tile keeping its switch; Browse what is not.
//
// One search over both, whichever tab is open: whoever types a name wants the extension, and "nothing matches" on the
// tab that happened not to hold it sent them away from one they had. While it holds words, both answer under each
// other, and a press on either tab puts the search away.
//
// The tab rides the URL (`?view=browse|installed`) rather than component state, so a reload or pasted link lands on the
// same view; a bare URL opens the view last picked here, Installed until one has been, since that is where whatever
// waits for a person is.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is the lists, each extension's switch
// and its own settings, and whether installs update by themselves; Advanced adds reloading the extension host by hand,
// which registry Browse reads and, on an extension's page, its own answer for the next release and its publishing
// checks (ExtensionDetail.vue).

const t = useT();
const detail = usePageDetail(`extensions`, () => t(`sandbox.sandboxNav.extensions`));
const { advanced, level } = detail;

const VIEWS = [`installed`, `browse`] as const;
type View = (typeof VIEWS)[number];
const isView = (value: unknown): value is View => VIEWS.some((known) => known === value);

// Per browser, not per sandbox: which tab a person reaches for is a habit of theirs, not a fact about the box.
const VIEW_KEY = `intentic.extensionsView`;

const route = useRoute();
const router = useRouter();

// Below maintainer the section is read, not changed: Browse is not offered (the registry is a maintainer's read, and
// installing a maintainer's verb), the list keeps no switches, and one line over it says who changes things here.
const access = useAccess();
const manage = computed(() => access.can(`extensions.setEnabled`));
const browsable = computed(() => access.can(`capabilities.marketplace`));
const manageRefusal = computed(() => access.refusal(`extensions.setEnabled`));

const lastPicked = (): View => {
    const stored = storedValue(VIEW_KEY);
    return isView(stored) ? stored : `installed`;
};
const view = computed<View>(() => {
    if (!browsable.value) {
        return `installed`;
    }
    const asked = route.query[`view`];
    return isView(asked) ? asked : lastPicked();
});
// Switching views drops `ext`, since the open entry belongs to the list it was picked from, and the search, which was over
// both.
const show = (next: View): void => {
    storeValue(VIEW_KEY, next);
    query.value = ``;
    void router.replace({ query: { ...route.query, view: next, ext: undefined } });
};

const { entries, pending, invalid, unlisted, create, updatedSinceLoaded, installedSinceLoaded } = useExtensionList();
const { extensions, loaded: extensionsRead } = useExtensions();
// Read as the page opens, on either tab: the search is over both.
const { entries: listed, isFetching, refetch } = useRegistry({ read: browsable });
const listings = computed(() => listed.value.map((entry) => toListing(entry, extensions.value)));
// Until what is installed is known every listing is one to add, and the tab's count fell once it was.
const toAdd = computed(() => (extensionsRead.value.state === `waiting` ? [] : listingsToAdd(listings.value)));
const verifiedCount = computed(() => toAdd.value.filter((listing) => listing.entry.trust === `verified`).length);

const query = useRemembered(`extensions.query`, ``, `filter`);
const trust = useRemembered<`all` | `verified`>(`extensions.trust`, `all`, `filter`, [`all`, `verified`]);
// The entry whose page is asked for, handed to the list it belongs to.
const asked = computed(() => openEntryOf(route.query));
// Whether the open list has that page up in its place; the list says so itself, since only it knows whether `ext` names
// something it holds yet. The other list, drawn under a search, has none to open.
const detailOpen = ref(false);
const searching = computed(() => query.value.trim() !== `` && !detailOpen.value);
const drawn = (list: View): boolean => (searching.value ? list === `installed` || browsable.value : view.value === list);
const onDetail = (list: View, standing: boolean): void => {
    if (view.value === list) {
        detailOpen.value = standing;
    }
};
// How many each list found, as each counts itself; undefined until its code has landed and it has.
const found = ref<Partial<Record<View, number>>>({});
const nothingIn = (list: View): boolean => searching.value && found.value[list] === 0;
const nothingFound = computed(() => nothingIn(`installed`) && (!browsable.value || nothingIn(`browse`)));
// Each list raises its read's failure here, keeping one notice region for the section, which says those of the lists on
// screen: a registry that can't be read is nobody's concern on Installed until they search.
const failed = ref<Partial<Record<View, NoticeModel | undefined>>>({});
const readNotices = computed(() => VIEWS.map((list) => (drawn(list) ? failed.value[list] : undefined)));

// Below this many altogether a search box would be more chrome than the lists themselves.
const FILTERABLE_FROM = 8;
// There while the list is being read, as nearly every one is long enough: arriving with it, it pushed the tiles down.
const filterable = computed(
    () => extensionsRead.value.state === `waiting` || query.value !== `` || trust.value !== `all` || entries.value.length + toAdd.value.length >= FILTERABLE_FROM,
);

const clearSearch = (): void => {
    query.value = ``;
    trust.value = `all`;
};

// Both counts are inventories. What waits for a person is a mark instead of a number, in the same words the hub's row
// carries (extensionsOwed.ts), so a reader on Browse is told too; whoever can't act on it is not.
const owed = computed(() => extensionsOwed({ entries: entries.value, pending: pending.value, invalid: invalid.value, unlisted: unlisted.value }));
const installedOption = computed(() => {
    const { approvals, broken, updates, total, tone } = owed.value;
    const rows = [
        { label: t(`sandbox.sandboxExtensions.owedApprovals`), value: approvals },
        { label: t(`sandbox.sandboxExtensions.owedBroken`), value: broken },
        { label: t(`sandbox.sandboxExtensions.owedUpdates`), value: updates },
    ].filter((row) => row.value > 0);
    return {
        label: t(`sandbox.words.installed`),
        value: `installed` as View,
        badge: entries.value.length,
        ...(manage.value && total > 0
            ? { tone, mark: approvals + broken > 0 ? (`exclamation-circle` as const) : (`arrow-circle-up` as const), markTitle: { title: t(`shared.needs`), tone, rows } }
            : {}),
    };
});
const viewOptions = computed(() => [
    installedOption.value,
    ...(browsable.value ? [{ label: t(`ui.action.browse`), value: `browse` as View, badge: toAdd.value.length }] : []),
]);

// The other list, warmed at idle once the open one has drawn, so switching tabs draws at once.
useSectionWarmup(() => viewOptions.value.map((option) => (option.value === `installed` ? ExtensionsInstalled : ExtensionsBrowse)));

// Work started from this section, kept in the operations ledger rather than here (extensionWork.ts): the section's own
// verbs, the installed tiles' and Browse's installs. Whatever ended is said in the notice region until put away, which
// is also how an outcome that ended while the reader was elsewhere waits for them; an install whose page is open is that
// page's to say.
const section = useOperations<unknown>(SECTION);
const rows = useOperations<NoticeModel | undefined>(ROWS);
const installs = useOperations<void>(INSTALLS);

// Re-runs the extension host so a newly installed extension gets picked up, cheaper than a full page reload. Shows
// itself on the button and in the list, so it raises no receipt.
const reloading = computed(() => section.at(`reload`)?.state === `running`);
const reload = async (): Promise<void> => {
    await section.run(`reload`, {
        what: t(`sandbox.sandboxExtensions.reloading`),
        quiet: true,
        failed: t(`sandbox.sandboxExtensions.couldNotReload`),
        task: () => reloadExtensions(),
    });
};

// What the list calls these, for a sentence naming them.
const namesOf = (named: readonly { readonly id: string }[]): string =>
    named.map(({ id }) => entries.value.find((entry) => entry.extension.id === id)?.title ?? id).join(`, `);

// An update landed elsewhere while this tab still runs the old bundle; the button here is the same host reload,
// shown as a notice rather than auto-reloading since replacing the view mid-use is unwanted. Silent while an install
// from this page is under way: the list hears of it before the host does, and that install reloads the host itself.
const staleNotice = computed<NoticeModel | undefined>(() => {
    if (updatedSinceLoaded.value.length === 0 || installsInFlight.value.size > 0) {
        return undefined;
    }
    const names = namesOf(updatedSinceLoaded.value);
    const count = updatedSinceLoaded.value.length;
    const plural = t(`sandbox.sandboxExtensions.wasWere`, count);
    return {
        tone: `info`,
        title: t(`sandbox.sandboxExtensions.reloadToFinishUpdating`),
        detail: t(`sandbox.sandboxExtensions.updatedBrowserStillRunning`, { names, plural }),
        action: { label: t(`sandbox.sandboxExtensions.reloadNow`), run: () => void reload() },
    };
});

// The same for an extension installed or approved elsewhere (an agent's `capabilities add`, another tab): listed now,
// never loaded here. Offered rather than done, for the same reason as above: a reload re-runs every extension.
const newNotice = computed<NoticeModel | undefined>(() => {
    const added = installedSinceLoaded.value;
    if (added.length === 0 || installsInFlight.value.size > 0) {
        return undefined;
    }
    const names = namesOf(added);
    return {
        tone: `info`,
        title: t(`sandbox.sandboxExtensions.loadNewlyInstalled`, added.length),
        detail: t(`sandbox.sandboxExtensions.installedSinceLoaded`, { names }, added.length),
        action: { label: t(`sandbox.sandboxExtensions.loadNow`), run: () => void reload() },
    };
});

const creating = ref(false);
// The one way to add something that isn't listed, on both tabs: written here by an agent, or installed from a git
// repository as either type that can be, each on its own form at its install's address, where the agent's ask for one
// also lands; that page leads back here.
const addMenu = ref<{ show: (event: Event) => void } | undefined>();
// `url` makes each a link the browser can open elsewhere; a plain press goes there in the app.
const fromGit = (entry: `extension` | `plugin`, label: string): MenuItem => {
    const to = here(page.capabilities(entry, { query: { new: `1` } }));
    return { label, url: router.resolve(to).href, command: () => void router.push(to) };
};
const addItems = computed<MenuItem[]>(() => [
    { label: t(`sandbox.words.newExtension`), command: () => (creating.value = true) },
    fromGit(`extension`, t(`sandbox.sandboxExtensions.gitExtension`)),
    fromGit(`plugin`, t(`sandbox.sandboxExtensions.gitPlugin`)),
]);
// Browse's way to an extension it just installed, and a new extension's way to itself: its page on the Installed tab.
// The list opens it once its row arrives, which for a just-made one can be after the creation's host reload.
const reveal = (id: string | undefined): void => {
    storeValue(VIEW_KEY, `installed`);
    query.value = ``;
    void router.push({ query: { ...route.query, view: `installed`, ext: id } });
};
// Opens on the new extension's page. The creation itself (NewExtensionDialog) handed the wish to an agent and reloaded
// the host, so both happen whether or not this section is still open when it lands.
const created = (extension: { id: string }): void => reveal(extension.id);

// The hub scrolls as one page, so a page opened from a row far down would open at that row's depth, and closing it
// would drop the reader at the top of a long list. Opening goes to the section's top; the way back returns to where
// the list was left.
const root = useTemplateRef<HTMLElement>(`root`);
let left: { scroller: HTMLElement; top: number } | undefined;
const scrollerOf = (element: HTMLElement): HTMLElement | undefined => {
    for (let at = element.parentElement; at !== null; at = at.parentElement) {
        const { overflowY } = getComputedStyle(at);
        if ((overflowY === `auto` || overflowY === `scroll`) && at.scrollHeight > at.clientHeight) {
            return at;
        }
    }
    return undefined;
};
watch(detailOpen, async (open) => {
    const element = root.value;
    if (element === null) {
        return;
    }
    if (open) {
        const scroller = scrollerOf(element);
        left = scroller === undefined ? undefined : { scroller, top: scroller.scrollTop };
        await nextTick();
        if (scroller !== undefined && element.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
            element.scrollIntoView({ block: `start` });
        }
        return;
    }
    const back = left;
    left = undefined;
    await nextTick();
    if (back !== undefined) {
        back.scroller.scrollTop = back.top;
    }
});

const revealInstalled = (key: string, id: string | undefined): void => {
    dismissOperation(key);
    reveal(id);
};
// The open listing's install is said on its page, not here.
const openListing = computed(() => (view.value === `browse` ? asked.value : undefined));
const workNotices = computed<(NoticeModel | undefined)[]>(() => [
    // The dialog says a creation's failure while it is open; closed over one, the section does.
    ...section.all.value.filter((operation) => !(creating.value && operation.key === `${SECTION}/create`)).map((operation) => endedNotice(operation)),
    ...rows.all.value.map((operation) => endedNotice(operation, operation.value)),
    ...installs.all.value
        .filter((operation) => listingOf(operation.key) !== openListing.value)
        .map((operation) => installNotice(operation, extensions.value, (id) => revealInstalled(operation.key, id))),
]);
const dismissWork = (notice: NoticeModel): void => {
    if (notice.key !== undefined) {
        dismissOperation(notice.key);
    }
};
</script>

<template>
    <div ref="root" class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.extensions`)" />
        </div>
        <!-- Installed and Browse are two lists, so they are tabs, as every page's parts are. The section's verbs end the
             strip, as a page's own actions end its header, which leaves the filter below free to span the list. -->
        <!-- Read-only: the one line saying so takes the strip's place, since a single tab switches to nothing. -->
        <AccessNote v-if="!browsable && manageRefusal !== undefined" :reason="manageRefusal" :place="t(`sandbox.sandboxNav.extensions`)" />
        <div v-else :class="ui.tabStrip(`flex items-end gap-3 pointer-coarse:-mt-4`)">
            <!-- The click as well as the change: under a search, the tab already open is a press back to its list. -->
            <SegmentedControl
                class="min-w-0 flex-1"
                :model-value="view"
                :options="viewOptions"
                variant="underline"
                :aria-label="t(`sandbox.sandboxNav.extensions`)"
                @update:model-value="show"
                @click="query = ``"
            />
            <!-- One cluster, so the verbs stay together; put away while an entry's page is open, which has verbs of its own.
                 As tall as its 32px buttons on either tab, so Add never moves; that is taller than a tab, so the negative top margin lets them overhang the strip rather
                 than grow it: the strip stays a tab's height whether the cluster is up or not, and the tabs sit where
                 every other page's do instead of dropping when the list (rather than an entry's page) is open. -->
            <div v-if="!detailOpen" class="-mt-1.5 flex min-h-9 shrink-0 items-center gap-1.5 pb-1">
                <button
                    v-if="view === `browse`"
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :disabled="isFetching"
                    v-tooltip.top="t(`sandbox.sandboxExtensions.refreshRegistry`)"
                    :aria-label="t(`sandbox.sandboxExtensions.refreshRegistry`)"
                    @click="refetch"
                >
                    <Icon name="refresh" :spin="isFetching" />
                </button>
                <button
                    v-else-if="advanced"
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :disabled="reloading"
                    v-tooltip.top="t(`sandbox.sandboxExtensions.reloadExtensions`)"
                    :aria-label="t(`sandbox.sandboxExtensions.reloadExtensions`)"
                    v-action="reload"
                >
                    <Icon name="refresh" :spin="reloading" />
                </button>
                <!-- A labelled button, not an icon: it creates something, unlike the refresh, which only reads again. -->
                <template v-if="manage">
                    <Button :label="t(`ui.action.add`)" size="small" tier="boring" aria-haspopup="menu" @click="addMenu?.show($event)">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <ContextMenu ref="addMenu" :model="addItems" :min-width="13" />
                </template>
            </div>
        </div>

        <div v-if="readNotices.some(Boolean) || staleNotice || newNotice || workNotices.some(Boolean)" class="flex flex-col gap-2">
            <NoticeStack :of="[...readNotices, staleNotice, newNotice]" />
            <NoticeStack :of="workNotices" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="dismissWork" />
        </div>

        <!-- One search spanning both lists, as Capabilities' spans its catalog. -->
        <FilterBar
            v-if="filterable && !detailOpen"
            v-model="query"
            :placeholder="t(`sandbox.sandboxExtensions.search`)"
            :aria-label="t(`sandbox.sandboxExtensions.search`)"
        >
            <!-- Hidden while nothing is verified: a filter that could only empty the page misrepresents the catalogue. -->
            <template v-if="view === `browse` && !searching && (verifiedCount > 0 || trust !== `all`)" #controls>
                <SegmentedControl
                    v-model="trust"
                    :options="[
                        { label: t(`sandbox.words.all`), value: `all`, badge: toAdd.length },
                        { label: t(`sandbox.words.verified`), value: `verified`, badge: verifiedCount },
                    ]"
                />
            </template>
        </FilterBar>

        <NewExtensionDialog v-model="creating" :create="create" @created="created" />

        <!-- A list the search found nothing in keeps counting, and takes no room. -->
        <div v-if="drawn(`installed`)" :class="nothingIn(`installed`) ? `hidden` : ``">
            <ExtensionsInstalled
                :query="query"
                :open="view === `installed` ? asked : undefined"
                :manage="manage"
                :browsable="browsable"
                @notice="failed.installed = $event"
                @matched="found.installed = $event"
                @browse="show(`browse`)"
                @detail="onDetail(`installed`, $event)"
            />
        </div>
        <div v-if="drawn(`browse`)" :class="nothingIn(`browse`) ? `hidden` : ``">
            <ExtensionsBrowse
                :query="query"
                :trust="searching ? `all` : trust"
                :open="view === `browse` ? asked : undefined"
                @notice="failed.browse = $event"
                @matched="found.browse = $event"
                @clear="clearSearch"
                @reveal="reveal"
                @detail="onDetail(`browse`, $event)"
            />
        </div>
        <div v-if="nothingFound" :class="ui.emptyState(`flex flex-col items-center gap-2 py-6`)">
            <span>{{ t(`sandbox.sandboxExtensions.nothingFound`) }}</span>
            <Button tier="boring" size="small" :label="t(`ui.action.clearFilter`)" @click="clearSearch" />
        </div>
    </div>
</template>
