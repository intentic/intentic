<script lang="ts">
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
const NewExtensionDialog = defineAsyncComponent(() => import("./NewExtensionDialog.vue"));
</script>

<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import { Button, ContextMenu, ui, FilterBar, type NoticeModel, NoticeStack, SegmentedControl, vAction } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { storedValue, storeValue } from "../../../app/storage/browserStorage";
import { useExtensionList } from "../../extensions/useExtensionList";
import { useExtensions } from "../../../models/extensions/useExtensions";
import { useRegistry } from "../../extensions/useRegistry";
import { reloadExtensions } from "../../../extension-host/useExtensionHost";
import { dismissOperation, useOperations } from "../../../workbench/operations/operations";
import { toListing, updateCount } from "../../../models/sandbox/discoverListing";
import { openEntryOf } from "./extensionRoute";
import { endedNotice, ROWS, SECTION } from "./extensionWork";
import ExtensionUpdatesLine from "./ExtensionUpdatesLine.vue";
import { INSTALLS, type InstallVerb, installNotice, installsInFlight, listingOf } from "./installsInFlight";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import AccessNote from "../../../components/access/AccessNote.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The sandbox hub's Extensions section, laid out as the Connections page is, less the rail the hub already provides:
// the two lists as tabs with the section's verbs at the strip's end, one filter spanning whichever list is open, and an
// entry picked from either list opened as its own page in the list's place, with the way back named after the list
// (`?ext=`). Both lists are drawn as Capabilities draws its catalog, tiles in one grid, so the section reads as one
// catalog in two halves: Installed what is here, each tile keeping its switch; Browse what the registry publishes. The
// tab rides the URL (`?view=browse|installed`) rather than component state, so a reload or pasted link lands on the same
// view; a bare URL opens the view last picked here, Browse until one has been.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is the lists, each extension's switch
// and its own settings, and whether installs update by themselves; Advanced adds reloading the extension host by hand
// and, on an extension's page, its own answer for the next release and its publishing checks (ExtensionDetail.vue).

const t = useT();
const detail = usePageDetail(`extensions`, () => t(`sandbox.sandboxNav.extensions`));
const { advanced, level } = detail;

const VIEWS = [`installed`, `browse`] as const;
type View = (typeof VIEWS)[number];
const isView = (value: unknown): value is View => VIEWS.some((known) => known === value);

// Per browser, not per sandbox: which pill a person reaches for is a habit of theirs, not a fact about the box.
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
    return isView(stored) ? stored : `browse`;
};
const view = computed<View>(() => {
    if (!browsable.value) {
        return `installed`;
    }
    const asked = route.query[`view`];
    return isView(asked) ? asked : lastPicked();
});
// Switching views drops `ext`: the open entry belongs to the list it was picked from.
const show = (next: View): void => {
    storeValue(VIEW_KEY, next);
    void router.replace({ query: { ...route.query, view: next, ext: undefined } });
};

const { entries, create, checkUpdates, updatesCheckedAt, updatedSinceLoaded, installedSinceLoaded } = useExtensionList();
const { extensions } = useExtensions();
// Reads the registry only while Browse is shown; the update count then costs nothing on the installed view.
const { entries: listed, isFetching, refetch } = useRegistry({ read: computed(() => view.value === `browse`) });
const listings = computed(() => listed.value.map((entry) => toListing(entry, extensions.value)));
const updatable = computed(() => updateCount(listings.value));
// Only an install from a registry has updates to take; without one the line would answer a question nobody has.
const fromRegistry = computed(() => extensions.value.some((extension) => extension.source === `installed`));

// Below this many rows a filter box would be more chrome than the list itself; the threshold differs per view.
const FILTERABLE_FROM: Record<View, number> = { installed: 8, browse: 6 };

const query = ref(``);
const mode = ref<`all` | `on` | `off`>(`all`);
const trust = ref<`all` | `verified`>(`all`);
// How many rows the current view's filter left, drawn on the field that did the narrowing.
const matched = ref(0);
// Whichever view is mounted raises its read's failure here, keeping one notice region for the section.
const viewNotice = ref<NoticeModel | undefined>(undefined);

// How many published listings match the query, ignoring the trust pills; zero while the registry cache is cold.
const publishedMatches = computed(() => {
    const needle = query.value.trim().toLowerCase();
    return needle === `` ? 0 : listings.value.filter((listing) => listing.search.includes(needle)).length;
});

const total = computed(() => (view.value === `installed` ? entries.value.length : listings.value.length));
const filterable = computed(() => total.value >= FILTERABLE_FROM[view.value]);
const enabledCount = computed(() => entries.value.filter((entry) => entry.extension.enabled).length);
const verifiedCount = computed(() => listings.value.filter((listing) => listing.entry.trust === `verified`).length);

const clearFilters = (): void => {
    query.value = ``;
    mode.value = `all`;
    trust.value = `all`;
};

// Both counts are inventories; the update count is a mark instead, since it isn't the size of either list. Browse is
// offered only to a reader who may read the registry.
const browseOption = computed(() => ({
    label: t(`ui.action.browse`),
    value: `browse` as View,
    badge: listings.value.length,
    ...(updatable.value > 0
        ? {
              mark: `arrow-circle-up` as const,
              markTitle: {
                  title: t(`sandbox.sandboxExtensions.newerCommits`),
                  rows: [{ label: t(`sandbox.sandboxExtensions.updatable`), value: updatable.value }],
              },
          }
        : {}),
}));
const viewOptions = computed(() => [
    { label: t(`sandbox.words.installed`), value: `installed` as View, badge: entries.value.length },
    ...(browsable.value ? [browseOption.value] : []),
]);

// The other list, warmed at idle once the open one has drawn, so switching tabs draws at once.
useSectionWarmup(() => viewOptions.value.map((option) => (option.value === `installed` ? ExtensionsInstalled : ExtensionsBrowse)));

// Work started from this section, kept in the operations ledger rather than here (extensionWork.ts): the section's own
// verbs, the installed tiles' and Browse's installs. Whatever ended is said in the notice region until put away, which
// is also how an outcome that ended while the reader was elsewhere waits for them; an install whose dialog is open is
// that dialog's to say.
const section = useOperations<unknown>(SECTION);
const rows = useOperations<NoticeModel | undefined>(ROWS);
const installs = useOperations<InstallVerb>(INSTALLS);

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

// An update landed elsewhere while this tab still runs the old bundle; the button here is the same host reload,
// shown as a notice rather than auto-reloading since replacing the view mid-use is unwanted. Silent while an install
// from this page is under way: the list hears of it before the host does, and that install reloads the host itself.
const staleNotice = computed<NoticeModel | undefined>(() => {
    if (updatedSinceLoaded.value.length === 0 || installsInFlight.value.size > 0) {
        return undefined;
    }
    const names = updatedSinceLoaded.value.map((extension) => extensionIdOf(extension.manifest)).join(`, `);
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
    const names = added.map((extension) => extensionIdOf(extension.manifest)).join(`, `);
    return {
        tone: `info`,
        title: t(`sandbox.sandboxExtensions.loadNewlyInstalled`, added.length),
        detail: t(`sandbox.sandboxExtensions.installedSinceLoaded`, { names }, added.length),
        action: { label: t(`sandbox.sandboxExtensions.loadNow`), run: () => void reload() },
    };
});

// States when updates were last checked, re-rendered on every refetch so it stays as fresh as the check: the registry
// round for every installed extension, which the line's own time says once it lands.
const checking = computed(() => section.at(`check`)?.state === `running`);
const checkNow = async (): Promise<void> => {
    await section.run(`check`, {
        what: t(`sandbox.sandboxExtensions.checkingUpdates`),
        quiet: true,
        failed: t(`sandbox.sandboxExtensions.couldNotCheckUpdates`),
        task: () => checkUpdates(),
    });
};

const creating = ref(false);
// The two types an install from git can be, each opening its own form at its install's address, where the agent's ask
// for one also lands; that page leads back here.
const gitMenu = ref<{ show: (event: Event) => void } | undefined>();
const gitItems = computed<MenuItem[]>(() =>
    (
        [
            [`extension`, t(`sandbox.sandboxExtensions.gitExtension`)],
            [`plugin`, t(`sandbox.sandboxExtensions.gitPlugin`)],
        ] as const
    ).map(([entry, label]) => ({ label, command: () => void router.push(here(page.capabilities(entry, { query: { new: `1` } }))) })),
);
// Browse's way to an extension it just installed, and a new extension's way to itself: its page on the Installed tab.
// The list opens it once its row arrives, which for a just-made one can be after the creation's host reload.
const reveal = (id: string | undefined): void => {
    storeValue(VIEW_KEY, `installed`);
    void router.push({ query: { ...route.query, view: `installed`, ext: id } });
};
// Opens on the new extension's page. The creation itself (NewExtensionDialog) handed the wish to an agent and reloaded
// the host, so both happen whether or not this section is still open when it lands.
const created = (extension: { id: string }): void => reveal(extension.id);

// Whether the open list has an entry's page up in its place; each list says so itself, since only it knows whether
// the `ext` it was handed names something it holds yet.
const detailOpen = ref(false);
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
// The open listing's install is said in its dialog, not here.
const openListing = computed(() => (view.value === `browse` ? openEntryOf(route.query) : undefined));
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
        <div v-else :class="ui.tabStrip(`flex items-end gap-3`)">
            <SegmentedControl
                class="min-w-0 flex-1"
                :model-value="view"
                :options="viewOptions"
                variant="underline"
                :aria-label="t(`sandbox.sandboxNav.extensions`)"
                @update:model-value="show"
            />
            <!-- One cluster, so the verbs stay together; put away while an entry's page is open, which has verbs of its own.
                 Its 32px buttons stand taller than a tab, so the negative top margin lets them overhang the strip rather
                 than grow it: the strip stays a tab's height whether the cluster is up or not, and the tabs sit where
                 every other page's do instead of dropping when the list (rather than an entry's page) is open. -->
            <div v-if="!detailOpen" class="-mt-1.5 flex shrink-0 items-center gap-1.5 pb-1">
                <!-- A labelled button, not an icon: it creates something, unlike the refresh, which only reads again. -->
                <template v-if="view === `installed`">
                    <Button v-if="manage" :label="t(`sandbox.words.newExtension`)" size="small" tier="boring" @click="creating = true">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <!-- From a git repository, either type: an intentic extension or a Claude plugin, each on its install's form. -->
                    <Button v-if="manage" :label="t(`sandbox.sandboxExtensions.fromGit`)" size="small" tier="boring" aria-haspopup="menu" @click="gitMenu?.show($event)">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                    <ContextMenu v-if="manage" ref="gitMenu" :model="gitItems" :min-width="12" />
                    <button
                        v-if="advanced"
                        type="button"
                        :class="ui.iconButton({ size: `lg` })"
                        :disabled="reloading"
                        v-tooltip.top="t(`sandbox.sandboxExtensions.reloadExtensions`)"
                        :aria-label="t(`sandbox.sandboxExtensions.reloadExtensions`)"
                        v-action="reload"
                    >
                        <Icon name="refresh" :spin="reloading" />
                    </button>
                </template>
                <button
                    v-else
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :disabled="isFetching"
                    v-tooltip.top="t(`sandbox.sandboxExtensions.refreshRegistry`)"
                    :aria-label="t(`sandbox.sandboxExtensions.refreshRegistry`)"
                    @click="refetch"
                >
                    <Icon name="refresh" :spin="isFetching" />
                </button>
            </div>
        </div>

        <div v-if="viewNotice || staleNotice || newNotice || workNotices.some(Boolean)" class="flex flex-col gap-2">
            <NoticeStack :of="[viewNotice, staleNotice, newNotice]" />
            <NoticeStack :of="workNotices" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="dismissWork" />
        </div>

        <!-- The open tab's instrument, spanning the list it narrows as Capabilities' does: the search takes the row, the
             tab's own pills ride #controls. -->
        <FilterBar
            v-if="filterable && !detailOpen"
            v-model="query"
            :placeholder="
                view === `installed` ? t(`sandbox.sandboxExtensions.nameContribution`) : t(`sandbox.sandboxExtensions.namePublisherWhatDoes`)
            "
            :aria-label="
                view === `installed`
                    ? t(`sandbox.sandboxExtensions.filterInstalledExtensions`)
                    : t(`sandbox.sandboxExtensions.searchPublishedExtensions`)
            "
        >
            <template v-if="view === `installed`" #controls>
                <SegmentedControl
                    v-model="mode"
                    :options="[
                        { label: t(`sandbox.words.all`), value: `all`, badge: entries.length },
                        { label: t(`sandbox.sandboxExtensions.on`), value: `on`, badge: enabledCount },
                        { label: t(`sandbox.sandboxExtensions.off`), value: `off`, badge: entries.length - enabledCount },
                    ]"
                />
            </template>
            <!-- Hidden while nothing is verified: a filter that could only empty the page misrepresents the catalogue. -->
            <template v-else-if="verifiedCount > 0" #controls>
                <SegmentedControl
                    v-model="trust"
                    :options="[
                        { label: t(`sandbox.words.all`), value: `all`, badge: listings.length },
                        { label: t(`sandbox.words.verified`), value: `verified`, badge: verifiedCount },
                    ]"
                />
            </template>
        </FilterBar>

        <!-- Whether installs from a registry update by themselves, over whichever list is open: it is about both. -->
        <ExtensionUpdatesLine
            v-if="fromRegistry && !detailOpen"
            :manage="manage"
            :checked-at="updatesCheckedAt"
            :checking="checking"
            @check="checkNow"
            @open="reveal"
            @browse="show(`browse`)"
        />

        <NewExtensionDialog v-model="creating" :create="create" @created="created" />

        <ExtensionsInstalled
            v-if="view === `installed`"
            :query="query"
            :mode="mode"
            :published-matches="publishedMatches"
            :manage="manage"
            :browsable="browsable"
            @notice="viewNotice = $event"
            @matched="matched = $event"
            @browse="show(`browse`)"
            @clear="clearFilters"
            @detail="detailOpen = $event"
        />
        <ExtensionsBrowse
            v-else
            :query="query"
            :trust="trust"
            @notice="viewNotice = $event"
            @matched="matched = $event"
            @clear="clearFilters"
            @reveal="reveal"
            @detail="detailOpen = $event"
        />
    </div>
</template>
