<!-- Shared shell for a hub page — title, section index, and the active section's body — used by the sandbox hub and settings hub. -->
<script setup lang="ts">
import {
    type IconName,
    type NavGroup,
    NavRail,
    providePageBack,
    recall,
    remember,
    SegmentedControl,
    SplitView,
    Stage,
    useDevice,
    usePageBack,
} from "@intentic/ui";
import { sectionIcon } from "@intentic/ui/icons";
import { computed, useId, watch } from "vue";
import { type RouteLocationRaw, useRoute, useRouter } from "vue-router";
import { doorTo } from "../navigation/doors";
import { hubDrills, hubNamedSection, hubSectionParam } from "./hubDrill";
import { type HubTab, hubRowOf, hubRowParts, hubRowSections } from "./hubNav";
import HubIndex from "./HubIndex.vue";
import HubRailRow from "./HubRailRow.vue";
import HubSectionSwitcher from "./HubSectionSwitcher.vue";
import HubTrail from "./HubTrail.vue";
import { hubWorkKey, provideHubSection } from "../operations/hubSection";
import { settingOfHash } from "./hubSearch";
import HubSearchField from "./HubSearchField.vue";
import HubSearchResults from "./HubSearchResults.vue";
import { seekSetting } from "./settingAnchor";
import { provideHubHead } from "./hubHead";
import type { HubSearchPanel } from "./useHubSearchPanel";
import { useT } from "@intentic/ui/i18n";
import { embedded } from "../../app/environments/nativeApp";

const t = useT();

const {
    title,
    description,
    groups,
    routeName,
    defaultSlug,
    addressable = false,
    withheld = [],
    ready = true,
    search,
    sectionIcons = false,
} = defineProps<{
    title: string;
    description?: string;
    /**
     * The hub's name (`sandbox`, `settings`), which its sections' work is kept under (hubWork.ts). Their addresses are
     * the route the hub is drawn on, with another `:tab`.
     */
    routeName: string;
    /** The section the param-less URL shows. Its row writes no param, so no section has two URLs. */
    defaultSlug: string;
    /**
     * Whether every row must name its own slug, param-less form included. Set when the param-less URL is not one this
     * reader may stand on — a guest's hub root is a path the shell fence sends it home from, so the one row it has
     * would otherwise link somewhere it is bounced off.
     */
    addressable?: boolean;
    groups: readonly NavGroup<HubTab>[];
    /**
     * Sections this reader may not open: no row in the index, but still an address. A link or a bookmark to one opens
     * it rather than being sent to the default without a word, and the hub draws there what stands in its place.
     */
    withheld?: readonly string[];
    /** Holds the unknown-slug redirect while the set is still filling in. */
    ready?: boolean;
    /**
     * The hub's search over both hubs' pages and settings (useHubSearchPanel.ts), drawn above the index; while
     * something is typed its answers stand in the index's place. Made by the hub, so this stays a layout.
     */
    search?: HubSearchPanel;
    /**
     * Whether a row's slug is a view-section id, whose glyph the icon map canonicalizes (the sandbox hub's sections
     * carry the views' names). Off — the settings hub — a row draws the icon it carries: two of its slugs (`access`,
     * `projects`) name view sections there for other things, and the map would draw those glyphs instead.
     */
    sectionIcons?: boolean;
}>();

const route = useRoute();
const router = useRouter();

// The index's rows, and the sections behind them: a row with parts is one row in the index and a section per part,
// each at an address of its own.
const rows = computed<readonly HubTab[]>(() => groups.flatMap((group) => group.items));
// The groups as drawn: a hub whose slugs are view-section ids wears the map's canonical glyph; any other wears the
// icon its rows carry (HubTab.icon is required either way, so nothing is ever undrawn).
const drawn = computed<readonly NavGroup<HubTab>[]>(() =>
    sectionIcons
        ? groups.map((group) => ({
              ...group,
              items: group.items.map((item) => ({ ...item, icon: sectionIcon(item.slug, item.icon) ?? item.icon })),
          }))
        : groups,
);
const tabs = computed<readonly HubTab[]>(() => rows.value.flatMap(hubRowSections));
// Every address this hub answers: the sections its index offers, and the ones it withholds from this reader.
const slugs = computed<readonly string[]>(() => [...tabs.value.map((tab) => tab.slug), ...withheld]);

const named = computed(() => hubNamedSection(route.params[`tab`], route.hash, defaultSlug));

const activeSlug = computed<string>(() => {
    const tab = named.value;
    if (tab === undefined) {
        return defaultSlug;
    }
    // Unknown while the set is still filling means unknown YET: falling back would draw one section and swap it for
    // another under the reader — the same reason the redirect below waits for `ready`.
    return slugs.value.includes(tab) || !ready ? tab : defaultSlug;
});

// A PHONE DRILLS DOWN: the hub's root is its index, and a section is a page of its own with a way back to it. The
// strip this replaced wrapped every section into a cloud of pills above every page (seventeen on a sandbox with
// extensions), which put the whole index between the reader and the page they had already picked. A reader who may
// not stand on the root (a guest, `addressable`) or a hub of one section has no index worth a page of its own.
const { mobile } = useDevice();
const drill = computed(() => hubDrills(mobile.value, addressable, rows.value.length));
const onIndex = computed(() => drill.value && named.value === undefined);

// Drilling names every section, the default one included: its param-less URL is the index there. A section is the
// hub's own route with another `:tab`, so the frame and the sandbox it is drawn in stay (`/s/<sandbox>/settings/<tab>`,
// `/home/<sandbox>/settings/<tab>`, a folder window's `account/<tab>`). By its name: a location of params alone would
// keep the `:tab` on screen where it names none.
const linkTo = (slug: string) => ({ name: route.name, params: { tab: hubSectionParam(slug, defaultSlug, addressable || drill.value) } });
const indexLink = () => ({ name: route.name, params: { tab: undefined } });
const activeRow = computed<HubTab | undefined>(() => hubRowOf(rows.value, activeSlug.value));
// A section's row leads back to what was last open in it, as a rail tile does (navigation/doors.ts); a row with parts to the
// part last read, and to its first from itself. It is current while any of them is open, whichever the reader went to.
const sectionDoor = (slug: string): RouteLocationRaw => doorTo(router.resolve(linkTo(slug)).fullPath);
const partId = (row: HubTab): string => `hub.${routeName}.${row.slug}`;
const rowLink = (row: HubTab): RouteLocationRaw => {
    const sections = hubRowParts(row);
    const last = sections.length > 1 && row.slug !== activeRow.value?.slug ? recall(partId(row), `place`) : undefined;
    return sectionDoor((sections.find((section) => section.slug === last) ?? sections[0])?.slug ?? row.slug);
};
watch(
    [activeRow, activeSlug],
    ([row, slug]) => {
        if (row !== undefined && hubRowParts(row).length > 1) {
            remember(partId(row), `place`, slug);
        }
    },
    { immediate: true },
);
const wide = computed(() => tabs.value.find((tab) => tab.slug === activeSlug.value)?.wide === true);

// The tabs above a section whose row stands for several: the row's parts, in its order. A row down to one part (the
// rest withheld from this reader) draws none, since a single tab switches to nothing.
const parts = computed<readonly HubTab[]>(() => activeRow.value?.parts ?? []);

// A page opened from inside a section (`pages`), with the section it goes back to: what the index has no row for, so the
// page is named over its body, after its section (HubTrail.vue), and on a phone at the head of the screen.
const opened = computed(() => {
    const row = activeRow.value;
    const page = row?.pages?.find((each) => each.slug === activeSlug.value);
    return row === undefined || page === undefined ? undefined : { page, row, to: linkTo(row.slug) };
});

// A drilled section wears its row's name (a part's own is the tab under it); the hub's moves to the way back.
const activeLabel = computed(() => opened.value?.page.short ?? opened.value?.page.label ?? activeRow.value?.label);
const pageTitle = computed(() => (drill.value && !onIndex.value ? (activeLabel.value ?? title) : title));
const pageDescription = computed(() => (drill.value && !onIndex.value ? undefined : description));

// Back from a section is back to the index, and from a page opened inside one back to that section: a step back when that
// is where the reader came from, so history holds no loop, and a replace otherwise (a link from a chat straight into a
// section), so the index's own way back still leads to wherever they were before.
const backTo = (link: RouteLocationRaw): void => {
    if (router.options.history.state[`back`] === router.resolve(link).fullPath) {
        router.back();
        return;
    }
    void router.replace(link);
};
const backOut = computed(() =>
    opened.value === undefined ? { title, link: indexLink() } : { title: opened.value.row.label, link: opened.value.to },
);
const shellBack = usePageBack();
// Inside the Android app its own toolbar and back gesture are the way back (app/environments/nativeApp.ts), and they step
// back through this page's history, from a section to the index it was opened from.
const inApp = embedded();
providePageBack(
    computed(() =>
        drill.value && !onIndex.value && !inApp
            ? { label: t(`shell.hubLayout.backTo`, { title: backOut.value.title }), go: () => backTo(backOut.value.link) }
            : shellBack.value,
    ),
);

// The controls the section on screen puts beside the page's title (hubHead.ts): its Simple | Advanced switch.
const head = provideHubHead();

// The address the section on screen reports its long-running work under, so no view has to be told which row it
// lives on. The hub draws the mark; what it says comes back through this hub's own badges.
provideHubSection(computed(() => hubWorkKey(routeName, activeSlug.value)));

// A row's tabs are controls, not links, so they navigate by hand.
const select = (slug: string): void => {
    void router.push(sectionDoor(slug));
};

// A section's own mark keeps the tab's chip; a run takes it only where there is none, turning, and says what it is in
// the tab's title — a tab has no second corner to put it in. What a section's badge counts is owed (`info` where it names
// no tone, as on the rail) unless it says `neutral`; a run is neither, so it turns with no plate under it.
const optionOf = (tab: HubTab) => {
    const running = tab.badge?.running;
    const turning = tab.badge?.mark === undefined && running !== undefined;
    const tone = tab.badge?.tone ?? `info`;
    return {
        label: tab.label,
        value: tab.slug,
        badge: tab.badge?.count,
        mark: (turning ? `spinner` : tab.badge?.mark) as IconName | undefined,
        markSpin: turning,
        ...(turning || tone === `neutral` ? {} : { tone }),
        ...(running === undefined ? {} : { markTitle: running }),
    };
};
const partOptions = computed(() => parts.value.map(optionOf));

// An address that names a card (`#setting-<id>`, a search answer or a link to one) lands on it once the section has
// drawn it: the router's own scroll gives up while the section is still reading what it shows (settingAnchor.ts).
watch(
    () => route.hash,
    (hash) => {
        const setting = settingOfHash(hash);
        if (setting !== undefined) {
            void seekSetting(setting);
        }
    },
    { immediate: true },
);

const searchList = useId();
const searching = computed(() => search?.searching.value === true);

// An unknown slug (`settings/nonsense`) resolves to the default: clean the URL back to the canonical one, which on a
// phone is the index.
watch(
    [() => route.params[`tab`], slugs, () => ready],
    ([tab, known, settled]) => {
        if (settled && typeof tab === `string` && tab.length > 0 && !known.includes(tab)) {
            void router.replace(drill.value ? indexLink() : linkTo(defaultSlug));
        }
    },
    { immediate: true },
);
</script>

<template>
    <!-- With room, the index docks to the shell's rail with the hub's name at its head and the section beside it (<SplitView>). -->
    <!-- A phone swaps: the index or one section, never both on screen (see `drill`). -->
    <SplitView
        :title="pageTitle"
        :description="pageDescription"
        :width="wide ? `wide` : `content`"
        scroll="page"
        :mobile="drill ? `swap` : `collapse`"
        :detail-open="!onIndex"
        :at="drill ? undefined : (opened?.page.slug ?? activeRow?.slug ?? activeSlug)"
    >
        <!-- The open section's own controls for the whole page (hubHead.ts), beside the title: the top-right corner over
             the body on a desktop, the title row on a phone. Only while a section is open and registered some. -->
        <template v-if="head !== undefined && !onIndex" #actions><component :is="head" /></template>

        <!-- Beside a docked index, at the other end of the same line; folded, under the control that names the section. With the
             index drawn down to its bar the section is named here, by the control a narrow pane has for it. -->
        <template #trail="{ tucked }">
            <HubTrail v-if="opened" :from="opened.row.label" :to="opened.to" :page="opened.page.label" />
            <HubSectionSwitcher v-else-if="tucked && rows.length > 1" :groups="drawn" :active="activeRow" :link-to="rowLink" />
        </template>

        <!-- A desktop pane too narrow for the rail beside the page folds the rail to the row it has picked: the section on
             screen named on one control that opens the whole index, with the search beside it. Until 2026-12-08 it drew
             every section as a pill here, wrapped over three or four lines above the page (HubSectionSwitcher.vue). -->
        <template v-if="!drill" #compact>
            <div class="flex flex-col gap-2">
                <!-- One row, never wrapped: a long section name truncates past two thirds of it rather than pushing the search under it, so the page
                     does not jump as the reader moves between sections. -->
                <div class="flex items-center gap-2">
                    <HubSectionSwitcher v-if="rows.length > 1" class="max-w-2/3 shrink-0" :groups="drawn" :active="activeRow" :link-to="rowLink" />
                    <div v-if="search" class="min-w-0 flex-1"><HubSearchField :search="search" :list-id="searchList" /></div>
                </div>
                <HubSearchResults v-if="search && searching" :search="search" :list-id="searchList" look="rail" />
                <HubTrail v-if="opened" :from="opened.row.label" :to="opened.to" :page="opened.page.label" named />
            </div>
        </template>

        <template #rail>
            <div v-if="drill" class="flex flex-col gap-4">
                <HubSearchField v-if="search" :search="search" :list-id="searchList" />
                <HubSearchResults v-if="search && searching" :search="search" :list-id="searchList" look="page" />
                <HubIndex v-else :groups="drawn" :link-to="rowLink" />
            </div>
            <!-- While a search is typed the rail's groups give way to its answers, drawn where the rail draws an empty index; the field stays pinned, so typing never loses it. -->
            <NavRail v-else :aria-label="t(`shell.hubLayout.sections`)" :groups="searching ? [] : drawn">
                <template v-if="search" #pinned>
                    <HubSearchField :search="search" :list-id="searchList" />
                </template>
                <template v-if="search && searching" #empty>
                    <HubSearchResults :search="search" :list-id="searchList" look="rail" />
                </template>
                <template #row="{ item: tab }">
                    <HubRailRow :key="tab.slug" :tab="tab" :to="rowLink(tab)" :selected="tab.slug === activeRow?.slug" />
                </template>
            </NavRail>
        </template>

        <!-- Nothing mounts under the index: a section is a page a phone goes to, not one it keeps under the list. -->
        <template #detail>
            <template v-if="!onIndex">
                <!-- A row standing for several sections: its parts as tabs, underlined since they say what the pane is, then the one open. -->
                <!-- Under a finger a tab is 44px tall, its room above the word (SegmentedControl.vue), so the strip gives back that much
                     of what stands over it: two rows of tabs and a switch were a quarter of a phone before the page began. -->
                <div v-if="partOptions.length > 1" class="flex flex-col gap-6 pointer-coarse:gap-4">
                    <SegmentedControl
                        class="pointer-coarse:-mt-4"
                        :model-value="activeSlug"
                        :options="partOptions"
                        variant="underline"
                        :aria-label="activeRow?.label"
                        @update:model-value="select"
                    />
                    <Stage :at="activeSlug" by="tab" view="flex flex-col gap-6 pointer-coarse:gap-4"><slot :slug="activeSlug" /></Stage>
                </div>
                <slot v-else :slug="activeSlug" />
            </template>
        </template>
    </SplitView>
</template>
