<!-- SplitView folds below its measured width. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUpdate, ref, useSlots, watch } from "vue";
import Page from "./Page.vue";
import PageHeader from "./PageHeader.vue";
import SideColumn from "./SideColumn.vue";
import Stage from "./Stage.vue";
import { usePageBack, usePageBarUp } from "./pageBack.js";
import { ui } from "../../lib/ui.js";
import { useNarrow } from "../../composables/useNarrow.js";
import { useScrollReset } from "../../composables/useScrollReset.js";
import { useScrollportHeight } from "../../composables/useScrollportHeight.js";
import { provideCompact } from "./splitView.js";
import { provideSplitArea, useSplitArea } from "./splitArea.js";
import { INDEX_KEEPS, INDEX_WIDTH, INDEX_WIDTH_CSS, indexWidth, MAX_INDEX_WIDTH, MIN_INDEX_WIDTH, useIndexTucked } from "./indexColumn.js";
import { useT } from "../../i18n/index.js";

const t = useT();

const {
    mobile: mobileMode = `collapse`,
    detailOpen = false,
    detailHeads = false,
    detailBleeds = false,
    scroll = `panes`,
    scrollKey = undefined,
    at = ``,
    width = `content`,
    title,
    description,
} = defineProps<{
    title: string;
    description?: string;
    /** collapse: the rail narrows the body; swap: the rail selects a document, shown one pane at a time when folded. */
    mobile?: `collapse` | `swap`;
    /** `swap` only, whether a folded split is showing the document rather than the list. */
    detailOpen?: boolean;
    /** `swap` only, the open document heads itself, with its own way back to the list: a folded split gives it the whole
     *  pane, and the page's name (which would stand over that head as a second one) comes back with the list. */
    detailHeads?: boolean;
    /** `panes` only, and only with `detailHeads`: the open document takes the whole pane, with no page padding and no cap,
     *  since it scrolls itself and its scrollbar belongs at the pane's edge. It pads and caps its own column. */
    detailBleeds?: boolean;
    // What scrolls:
    // - `panes`: page is clamped, each pane scrolls itself; keeps your place in both (doc beside an index)
    // - `page`: the page scrolls and rail sticks; right for a long form, where clamping would nest a scrollbar
    scroll?: `panes` | `page`;
    // Identifies what's shown in `page` mode, so a subject change resets scroll instead of landing mid-page.
    scrollKey?: unknown;
    /** Which of the index's places the body shows (the address's `tab`, where it is in one): another one is another view, which
     *  takes its turn on a <Stage>. Without it the body changes in place, as a list narrowed by its index does. */
    at?: string;
    // The body's width cap, the same docked and folded (<Page>). `content` suits what is read down: rows, settings, a form.
    // `wide` is for what is read across: a grid of cards, a table, a map. `full` is for a body that runs sideways (a
    // pipeline's stages), which spends the whole screen the way the agents board does.
    width?: `content` | `wide` | `full`;
}>();

const slots = useSlots();
// The docked index's head draws its own way back, at a column's size rather than PageHeader's.
const back = usePageBack();

// The area this page is one of, when its host published one (splitArea.ts): its places take the docked column, and the
// page's own name moves over its body. Taken here and withheld from everything below, so a split drawn inside the page
// cannot dock the area a second time.
const area = useSplitArea();
provideSplitArea(computed(() => undefined));

// The reader sizes the column and tucks it into a bar (SideColumn.vue): one width for every index, each tucked on its own.
const tucked = useIndexTucked(() => area.value?.title ?? title);

// Below this width the body can't fit its rows beside the rail. Measured on the split's own root, which spans the
// pane in every arrangement (a docked rail and a folded page alike), so folding cannot change the width that called
// for it: 45rem of rail and body, plus the page's gutters either side.
const FOLD_AT_REM = 48;
const root = ref<HTMLElement | undefined>(undefined);
const narrow = useNarrow(root, FOLD_AT_REM);

// Resets scroll to top on a subject change, only in `page` mode; each pane resets itself in `panes` mode.
useScrollReset(root, () => (scroll === `page` ? scrollKey : undefined));

// THE INDEX DOCKS TO THE SHELL'S OWN RAIL (2026-11-09). With room for both, the rail is a column on the pane's left
// edge, full height, with the screen's name at its head, and the body takes the rest at its own cap, starting where
// the rail ends. It used to sit inside the page's centred 80rem with the body, which on a wide screen put a
// third of the screen between the app's icon rail and the index it opens (the second level of the same navigation)
// and moved the index sideways whenever the pane changed width. Only the body has lines to read, so only it is capped.
// Without a rail there is nothing to dock: the page stays the centred one every screen without an index is.
// Whether there is one is read again before every render: a view that withdraws its rail on one of its pages re-renders
// this, but `slots` is not reactive, and a computed over it alone would keep the first answer and dock an empty column.
const hasRail = ref(slots[`rail`] !== undefined);
const hasCompact = ref(slots[`compact`] !== undefined);
onBeforeUpdate(() => {
    hasRail.value = slots[`rail`] !== undefined;
    hasCompact.value = slots[`compact`] !== undefined;
});
const ownRail = computed(() => hasRail.value || hasCompact.value);
// Under the host's own bar, which names the page, the folded area's one control shares the line of the page's actions.
const barred = usePageBarUp();
const docked = computed(() => !narrow.value && (hasRail.value || area.value !== undefined));
// In an area the column is the area's: the page's own index folds above its body, as a narrow pane folds it.
const ownRailFolded = computed(() => ownRail.value && (narrow.value || area.value !== undefined));

// Two folded arrangements, below the docked one:
// - folded collapse: rail above detail, full width, both on screen (unless #compact overrides it)
// - folded swap: exactly one of them, since going into the document is the point
const showRail = computed(() => ownRailFolded.value && (mobileMode === `collapse` || !detailOpen));
const showDetail = computed(() => !narrow.value || mobileMode === `collapse` || detailOpen);

// Folded, the document has the pane to itself only while it is the one on screen.
const bleeds = computed(() => detailBleeds && detailHeads && scroll === `panes` && (docked.value || (mobileMode === `swap` && detailOpen)));

// What the rail is told, so a rail that has a compact form of its own changes at the same width the shell does, and takes
// it wherever it folds above the body (an area's page, splitArea.ts).
provideCompact(computed(() => narrow.value || ownRailFolded.value));

// A docked rail in `page` mode sticks to the top of the box the page scrolls in, and is exactly as tall as what shows
// of it, so its own rows scroll inside. Its edge runs the pane's full height by CSS alone (`min-h-full` on the root):
// a loading placeholder replays this tree's classes and inline styles, and a measured height baked into the root
// would replay one window's height into another's.
const scrollport = useScrollportHeight(root);
const viewport = computed(() => (docked.value && scroll === `page` && scrollport.value !== undefined ? `${scrollport.value}px` : undefined));

// ONE HEAD ROW OVER EVERY BODY. The page keeps it whether or not anything stands in it, docked as PageHeader keeps it
// undocked, so moving between an index's pages never moves where the page starts. Until 2026-12-23 a docked page drew it
// only for a description or some `#actions`: in Settings the pages with a Simple | Advanced switch started 62px below the
// ones without. The one body without it is a document that heads itself.
const headsItself = computed(() => detailHeads && detailOpen && mobileMode === `swap`);
const hasDescription = computed(() => description !== undefined && description !== ``);

// In folded swap mode, moving between the list and detail unmounts the old pane; if focus fell to <body>, land it on the newly shown pane.
const foldedRailEl = ref<HTMLElement>();
const foldedDetailEl = ref<HTMLElement>();
watch(
    () => [narrow.value, mobileMode === `swap`, detailOpen] as const,
    ([isNarrow, isSwap, isOpen], previous) => {
        if (!isNarrow || !isSwap || previous === undefined || previous[2] === isOpen) {
            return;
        }
        void nextTick(() => {
            const doc = root.value?.ownerDocument;
            if (doc !== undefined && (doc.activeElement === doc.body || doc.activeElement === null)) {
                (isOpen ? foldedDetailEl.value : foldedRailEl.value)?.focus({ preventScroll: true });
            }
        });
    },
);
</script>

<template>
    <!-- The root spans the pane in every arrangement: it is what `narrow` measures. -->
    <div
        ref="root"
        class="flex min-w-0"
        :class="[docked ? `` : `flex-col`, scroll === `panes` ? `h-full min-h-0 overflow-hidden` : docked ? `min-h-full` : ``]"
    >
        <!-- DOCKED: the index on the pane's left edge, the body beside it, as the root's own row. -->
        <template v-if="docked">
            <!-- THE INDEX IS A COLUMN OF ITS OWN, docked to the shell's rail: the same surface the rail stands on, so
                 rail and index read as one piece of navigation, the area and the page within it, and the body beside them
                 as the page. Full height (the column stretches the row) however short the body is; its contents stick to
                 the top of the scroll in `page` mode and scroll among themselves in either. -->
            <SideColumn
                v-slot="{ tuckAway }"
                v-model:width="indexWidth"
                v-model:tucked="tucked"
                class="group/index"
                :title="area?.title ?? title"
                :min="MIN_INDEX_WIDTH"
                :max="MAX_INDEX_WIDTH"
                :reset="INDEX_WIDTH"
                :keep="INDEX_KEEPS"
                :drawn-as="INDEX_WIDTH_CSS"
                :viewport="viewport"
            >
                <!-- `data-turn-live`: it stands beside each of its pages, and only its pick moves as one turns into the next. -->
                <div
                    data-turn-live
                    class="flex min-h-0 flex-col"
                    :class="scroll === `page` ? `sticky top-0 max-h-dvh` : `flex-1`"
                    :style="viewport === undefined ? undefined : { maxHeight: viewport }"
                >
                    <!-- WHAT THIS INDEX IS ("Settings", "Account", "Capabilities"), at the head of the index, at a column heading's
                         size: the body beside it carries its own headings, and a 2xl name in a 16rem column outweighed all of them.
                         One word where one will do. A page's padding below the top, the row the body's first line and its
                         `#actions` stand on, so the name and the page beside it start on one line (2026-12-03: an empty segment of
                         the window's top bar stood over it until then, holding it a bar's height lower than everything beside it).
                         Never whose it is: the shell's rail already wears the sandbox's face and the overview its name, and a third
                         copy of either was noise (2026-11-09). -->
                    <header class="mt-(--ui-page-padding) flex min-h-8 shrink-0 items-center gap-3 pl-5 pr-4">
                        <button
                            v-if="back"
                            type="button"
                            :class="ui.iconButton({ size: `md` }, `-ml-1 -mr-1 shrink-0`)"
                            :aria-label="back.label"
                            @click="back.go()"
                        >
                            <Icon name="arrow-left" />
                        </button>
                        <h1 v-if="area === undefined" class="min-w-0 flex-1 truncate text-lg leading-tight font-semibold tracking-tight">{{ title }}</h1>
                        <!-- An area's name heads its places; the page's own name is the body's (below), so it is not the page's h1. -->
                        <p v-else class="min-w-0 flex-1 truncate text-lg leading-tight font-semibold tracking-tight">{{ area.title }}</p>
                        <slot v-if="area === undefined" name="info" />
                        <!-- The press for what drawing the edge in does, there as the reader reaches for the column. -->
                        <button
                            type="button"
                            :class="
                                ui.iconButton(
                                    { size: `md` },
                                    `-mr-1.5 shrink-0 opacity-0 transition-opacity group-hover/index:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100`,
                                )
                            "
                            v-tooltip.bottom="{ title: t(`ui.sideColumn.tuckAway`), note: t(`ui.sideColumn.tuckAwayNote`) }"
                            :aria-label="t(`ui.sideColumn.tuckAway`)"
                            @click="tuckAway"
                        >
                            <Icon name="chevrons-left" class="text-xs" />
                        </button>
                    </header>
                    <div class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-(--ui-page-padding) pl-4 pr-2 pt-3">
                        <component :is="area.index" v-if="area !== undefined" />
                        <slot v-else name="rail" />
                    </div>
                </div>
            </SideColumn>
            <!-- A block when the page scrolls, never a flex column: Chromium cannot reuse a layout it did through columns nested
                 like that, so one row changing laid the whole page out again (150 automations: 3.6ms each time, 0.1 as a
                 block; 2026-12-22). -->
            <Stage
                :at="at"
                by="tab"
                class="min-w-0 flex-1"
                :class="scroll === `panes` ? `flex min-h-0 flex-col` : ``"
                :view="scroll === `panes` ? `flex min-h-0 flex-1 flex-col` : ``"
            >
                <!-- The page an undocked view draws, cap and gutters alike, centred in what the index leaves: the same view is as
                     wide with its index as without one, and a wide pane keeps the body in its middle. -->
                <Page
                    :width="width"
                    class="flex min-w-0 flex-col"
                    :class="[scroll === `panes` ? `min-h-0 flex-1` : ``, bleeds ? `!max-w-none !p-0` : ``]"
                >
                    <!-- What the title row carries besides the title, whose name heads the index: a sentence about what is
                         shown, and the view's controls in the top-right corner every view keeps them in (PageHeader.vue), over
                         the body they act on, as far above it as PageHeader stands. Kept, a control high, with neither
                         (`headsItself`, above). -->
                    <!-- In an area the column names the area, so the page names itself here, as an undocked page does. -->
                    <PageHeader v-if="area !== undefined" :title="title" :description="description">
                        <template v-if="$slots[`info`]" #info><slot name="info" /></template>
                        <template v-if="$slots[`actions`]" #actions><slot name="actions" /></template>
                    </PageHeader>
                    <header
                        v-else-if="!headsItself"
                        class="ui-page-header mb-6 flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2"
                    >
                        <!-- A page with no row in the index says where it is and what it is called, at the row's start: its host
                             says it in the folded index itself (`#compact`), so it stands here beside a docked one alone.
                             `tucked`: the index is down to its bar, which names the view and not the row picked in it. -->
                        <h1 v-if="tucked" class="sr-only">{{ title }}</h1>
                        <slot name="trail" :tucked="tucked" />
                        <p v-if="hasDescription" class="min-w-0 max-w-read flex-auto text-sm text-muted">{{ description }}</p>
                        <div v-if="$slots[`actions`]" class="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
                            <slot name="actions" />
                        </div>
                    </header>
                    <!-- `empty:hidden`: a strip whose notices are all absent right now keeps no margin over the body. -->
                    <div v-if="$slots[`strips`]" class="mb-4 flex shrink-0 flex-col gap-3 empty:hidden"><slot name="strips" /></div>
                    <!-- The page's own index, folded above its body: the column beside the rail is the area's. -->
                    <div v-if="showRail" class="mb-4 flex min-w-0 shrink-0 flex-col">
                        <slot v-if="$slots[`compact`]" name="compact" />
                        <slot v-else name="rail" />
                    </div>
                    <slot name="detail" :compact="false" />
                </Page>
            </Stage>
        </template>

        <!-- UNDOCKED (no index, or a pane too narrow for one beside the body): the screen's name, what it says about itself
             and its controls in PageHeader, the first row of the page's own column, as on every view that names itself over
             its page: desktop and phone alike, and a view drawing PageHeader itself alike. With panes, the page is the height
             its container gives it, and nothing past it: no column of its own to fill. -->
        <Page v-if="!docked" :width="width" class="flex flex-col" :class="[scroll === `panes` ? `min-h-0 flex-1 overflow-hidden` : ``, bleeds ? `!max-w-none !p-0` : ``]">
            <!-- In an area, a pane too narrow for its column is headed as a hub's is: the area's name, then its places folded
                 to the open one on a single control (the area's `compact`), which names the page. -->
            <PageHeader v-if="!headsItself" :title="area?.title ?? title" :description="description">
                <template v-if="$slots[`info`] || (area !== undefined && barred)" #info>
                    <component :is="area.compact" v-if="area !== undefined && barred" />
                    <slot name="info" />
                </template>
                <template v-if="$slots[`actions`]" #actions><slot name="actions" /></template>
            </PageHeader>
            <div v-if="area !== undefined && !barred" class="mb-4 flex min-w-0 shrink-0"><component :is="area.compact" /></div>

            <!-- Screen-wide banners (error, live run, draft), above the split so they're never inside the pane they describe.
                 Gone, margin and all, while none of them is showing (`empty:hidden`: Vue leaves only comments behind). -->
            <div v-if="$slots[`strips`]" class="mb-4 flex shrink-0 flex-col gap-3 empty:hidden"><slot name="strips" /></div>

            <!-- Folded: the rail above the body, full width (`collapse`), or one of the two at a time (`swap`). -->
            <div class="flex flex-col gap-4" :class="scroll === `panes` ? `min-h-0 flex-1` : ``">
                <!-- Nothing to index means no rail at all; with room and a rail, the docked arrangement above draws it.
                     In `panes` mode without `#compact`, let a lone rail take the full scrollport (`flex-1`) and bound a
                     collapsed rail (`max-h-[45%]`) so `NavRail` can scroll instead of being clipped by the root. -->
                <div
                    v-if="showRail"
                    ref="foldedRailEl"
                    tabindex="-1"
                    class="flex min-w-0 flex-col focus:outline-none"
                    :class="
                        scroll === `panes` && !$slots[`compact`]
                            ? showDetail
                                ? `max-h-[45%] min-h-0 shrink-0`
                                : `min-h-0 flex-1`
                            : `shrink-0`
                    "
                >
                    <slot v-if="$slots[`compact`]" name="compact" />
                    <slot v-else name="rail" />
                </div>
                <!-- `compact` is passed as a slot prop too, since an inline caller body sits above this component's injection and can't read it directly. -->
                <div
                    v-if="showDetail"
                    ref="foldedDetailEl"
                    tabindex="-1"
                    class="flex min-w-0 flex-1 flex-col focus:outline-none"
                    :class="scroll === `panes` ? `min-h-0` : ``"
                >
                    <slot name="detail" :compact="narrow" />
                </div>
            </div>
        </Page>
    </div>
</template>
