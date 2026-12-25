<script setup lang="ts">
import { primaryHeld } from "@intentic/ui/keys";
import { Button, ui, Icon, MarkdownDocument, ResponsiveOverlay, useNarrow, useTheme } from "@intentic/ui";
import { type MarkdownDecorator, offsetOfLine } from "@intentic/ui/markdown";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { blockTexts, markChanged, newBlocks } from "@intentic/ext-viewers/live-swap";
import { fileLinkDecorator } from "../../../lib/markdown/renderMarkdown";
import { useLayout } from "../../../workbench/window/useLayout";
import { openFileRefFromEvent, openWorkspaceRef } from "../../../models/workspace/files/openFileRef";
import { useViewScope } from "../../../app/workspaceScope";
import { linkScope } from "../../../lib/markdown/markdownFileLinks";
import { documentPicture } from "../../../models/workspace/home/thumbnails";
import type { LineJump } from "../../../models/workspace/tabs/workspaceTabs";
import CodeView from "./CodeView.vue";
import MarkdownOutline from "./MarkdownOutline.vue";
import { toggleTaskCheckbox } from "./markdownTasks";
import { useMarkdownOutline } from "./markdownOutline";
import { CHROME_SCOPE, viewerActionsTarget } from "../files/viewerChrome";
import { takeCaret } from "../files/caretRequest";
import { flashElement } from "@intentic/ui/motion";
import { light, unlight } from "../../../models/messages/rich/litWords";
import { onceShown } from "../files/editorLayout";
import { glides, owedJump, restingTop, spendJump, spotOf, untilReaderMoves } from "./landing";
import { useT } from "@intentic/ui/i18n";

// Markdown surface: one document (kit's <MarkdownDocument>), typeable wherever the host lets this reader write the file,
// as every text file is. Source view is an escape hatch, not half a toggle: Monaco, since a file can be huge, and where a
// search hit (a line fact) lands. Checkbox ticks are live while reading.

// `line`: a content-search hit landing here; `editable` is the host's answer to whether this reader may write the file.
const t = useT();

const { source, path, line, editable } = defineProps<{ source: string; path: string; line?: LineJump; editable?: boolean }>();
const emit = defineEmits<{ change: [value: string]; save: [value: string] }>();

const layout = useLayout();
// Which pane's breadcrumb these controls ride; with two panes open there are two of them.
const scope = inject(CHROME_SCOPE, `main`);

// Held, not watched, like the editable CodeView: `source` seeds it, and this surface owns the text after mount. One
// nobody types into follows it instead (below), the way a read-only CodeView does.
const doc = ref(source);

// Past this, the synchronous render pipeline doesn't scale; source view (Monaco) renders only visible lines.
const PROSE_MAX_CHARS = 256 * 1024;
const heavy = source.length > PROSE_MAX_CHARS;
const view = ref<`document` | `source`>(heavy ? `source` : `document`);

// Typeable wherever the host allows it, with no switch of its own to turn on: the Edit switch every file once answered
// to is gone (2026-09-16), and a preference it left behind would keep a reader whose browser never pressed it read-only.
const editing = computed(() => editable === true && view.value === `document`);

// Held as a computed so identity is stable and the component re-parses only when the decorator changes; a doc
// cross-referencing others (README → ARCHITECTURE.md) navigates within the reader's own scope. A picture beside the
// document is drawn from its own bytes in that scope: the cache is read inside the parse, which redraws when they land.
const viewScope = useViewScope();
// A `<picture>` offering a dark and a light version picks by the app's look, so a scheme change re-parses.
const { scheme } = useTheme();
const decorate = computed<MarkdownDecorator>(() => {
    const scope = viewScope.value;
    const links = fileLinkDecorator({
        dir: path.slice(0, path.lastIndexOf(`/`) + 1),
        scope,
        picture: (file) => documentPicture(scope, file),
        scheme: scheme.value,
    });
    const tickable = editable === true;
    return (fragment) => {
        links(fragment);
        // marked disables task boxes by default; enabling them makes a checklist here behave like any other.
        if (tickable) {
            for (const box of fragment.querySelectorAll<HTMLInputElement>(`input[type="checkbox"]`)) {
                box.removeAttribute(`disabled`);
                box.classList.add(`md-task-box`);
            }
        }
    };
});

const scroller = ref<HTMLElement>();
const outline = useMarkdownOutline(scroller);

// A document nobody is typing into takes an external change in place (an agent writing the file the reader has open):
// the reader keeps their place, the blocks whose text is new light for a moment, and where they follow the edits
// (FileViewer's Live chip) the first is brought into view. The diff is the viewers' own (liveSwap.ts).
watch(
    () => source,
    async (next) => {
        if (editable === true || next === doc.value) {
            return;
        }
        const before = scroller.value === undefined ? undefined : blockTexts(scroller.value);
        doc.value = next;
        await nextTick();
        if (before !== undefined && scroller.value !== undefined) {
            markChanged(scroller.value, newBlocks(before, scroller.value));
        }
    },
);
const surface = ref<InstanceType<typeof MarkdownDocument>>();
const sourceView = ref<InstanceType<typeof CodeView>>();

const onChange = (value: string): void => {
    unlight();
    doc.value = value;
    emit(`change`, value);
};

const save = (): void => {
    if (view.value === `source`) {
        sourceView.value?.save();
        return;
    }
    emit(`save`, surface.value?.text() ?? doc.value);
};
defineExpose({ save });

// A document the reader has just created takes the caret, as a new code file does (caretRequest.ts). The source view
// asks on its own mount, so only the document's case is answered here.
onMounted(() => {
    if (editing.value && takeCaret(path)) {
        surface.value?.focus();
    }
});

// Clicks while reading: a file mention opens it, a checkbox ticks; while editing, the same characters are just
// text under the caret.
const onPreviewClick = (event: MouseEvent): void => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === `checkbox`) {
        event.preventDefault();
        const boxes = [...(scroller.value?.querySelectorAll(`.md-prose input[type="checkbox"]`) ?? [])];
        const next = toggleTaskCheckbox(doc.value, boxes.indexOf(target));
        if (next !== undefined) {
            onChange(next);
        }
        return;
    }
    openFileRefFromEvent(event);
};

// While writing, a link is inert (a click places the caret), so Ctrl+click (⌘-click on a Mac) follows it, as a code editor does. Its
// target goes through the same decorator the rendered document uses, so a relative path opens the workspace file and
// an address opens its own tab.
const onEditingClick = (event: MouseEvent): void => {
    if (!primaryHeld(event) || !(event.target instanceof Element)) {
        return;
    }
    const link = event.target.closest<HTMLAnchorElement>(`a[data-md-href], .md-rendered a[href]`);
    if (link === null) {
        return;
    }
    event.preventDefault();
    let anchor = link;
    if (!link.classList.contains(`md-file-link`)) {
        const fragment = document.createDocumentFragment();
        anchor = document.createElement(`a`);
        anchor.setAttribute(`href`, link.dataset[`mdHref`] ?? link.getAttribute(`href`) ?? ``);
        fragment.append(anchor);
        decorate.value(fragment);
    }
    const file = anchor.dataset[`file`];
    if (file !== undefined && file !== ``) {
        const at = Number(anchor.dataset[`line`]);
        void openWorkspaceRef(file, Number.isInteger(at) && at > 0 ? at : undefined, linkScope(anchor.dataset));
        return;
    }
    const href = anchor.getAttribute(`href`) ?? ``;
    if (/^https?:\/\//iu.test(href)) {
        window.open(href, `_blank`, `noopener,noreferrer`);
    }
};

// ---- a jump ----
// A search hit is a line of the source. A document that can be typed in is drawn from that source, so the hit has a place
// in it; rendered prose has no stable line mapping, so there it lands in source view instead. A reader already in the
// source stays there, where CodeView lands it. Held in sight until they move, as there (landing.ts): the document is
// first drawn under its region's placeholder, and pictures and figures take their height after it.
const LEAD_PX = 60;
let landing: { readonly jump: LineJump; readonly start: number; readonly end: number } | undefined;
let stopLanding = (): void => {};

const letGo = (event?: Event): void => {
    stopLanding();
    if (landing !== undefined) {
        spendJump(landing.jump);
        landing = undefined;
    }
    // Scrolling leaves the words lit, to come back to; a press or a key has gone on to something else.
    if (event?.type === `pointerdown` || event?.type === `keydown`) {
        unlight();
    }
};

const showLanding = (glide: boolean): void => {
    const pane = scroller.value;
    const place = landing === undefined ? undefined : surface.value?.placeOf(landing.start, landing.end);
    if (pane === undefined || place === undefined || pane.clientHeight === 0) {
        return;
    }
    // Words inside something drawn (a table's source, a figure's) have no box of their own; the drawing does.
    const words = place.range.getBoundingClientRect?.();
    const box = words === undefined || words.height === 0 ? place.block.getBoundingClientRect() : words;
    const top = restingTop(
        { top: box.top - pane.getBoundingClientRect().top + pane.scrollTop, height: Math.min(box.height, pane.clientHeight) },
        { top: pane.scrollTop, height: pane.clientHeight },
        LEAD_PX,
    );
    if (top !== undefined) {
        pane.scrollTo({ top, behavior: glide && glides(pane.scrollTop, top, pane.clientHeight) ? `smooth` : `instant` });
    }
};

const landInDocument = (jump: LineJump, glide: boolean): void => {
    const pane = scroller.value;
    if (pane === undefined) {
        return;
    }
    stopLanding();
    const lines = doc.value.split(`\n`);
    const spot = spotOf(jump, lines.length, (at) => lines[at - 1] ?? ``);
    const from = offsetOfLine(doc.value, spot.line);
    landing = { jump, start: from + spot.start, end: from + spot.end };
    showLanding(glide);
    const place = surface.value?.placeOf(landing.start, landing.end);
    // The row, item or paragraph holding it: one block of the source is a whole list or table.
    const holder = place?.range.startContainer;
    const lit = (holder instanceof Element ? holder : holder?.parentElement)?.closest(`[data-md-row], li, tr`);
    const stopSeeing = onceShown(pane, () =>
        flashElement(lit !== null && lit !== undefined && place?.block.contains(lit) === true ? lit : place?.block),
    );
    if (place !== undefined && spot.end > spot.start) {
        const { startContainer, startOffset, endContainer, endOffset } = place.range;
        light([], { root: place.block, startContainer, startOffset, endContainer, endOffset });
    }
    const stopWaiting = untilReaderMoves(pane, letGo);
    const resized = `ResizeObserver` in globalThis ? new ResizeObserver(() => showLanding(false)) : undefined;
    for (const node of [pane, pane.firstElementChild]) {
        if (node !== null) {
            resized?.observe(node);
        }
    }
    stopLanding = () => {
        stopWaiting();
        stopSeeing();
        resized?.disconnect();
    };
};

if (owedJump(line) !== undefined && (editable !== true || heavy)) {
    view.value = `source`;
}
onMounted(() => {
    const jump = owedJump(line);
    if (jump !== undefined && view.value === `document`) {
        landInDocument(jump, false);
    }
});
watch(
    () => line,
    (next) => {
        if (next === undefined) {
            return;
        }
        if (editable !== true) {
            view.value = `source`;
        } else if (view.value === `document`) {
            landInDocument(next, true);
        }
    },
);
onBeforeUnmount(() => {
    stopLanding();
    if (landing !== undefined) {
        unlight();
    }
});

// Below three sections the first screen already shows the whole table of contents; a rail would repeat it.
const OUTLINE_MIN = 3;
const worthIt = computed(() => outline.headings.value.length >= OUTLINE_MIN);

// Measured off the pane, not the window; below it the rail doesn't dock, just one press away in the toolbar.
const RAIL_AT_REM = 57;
const root = ref<HTMLElement>();
const narrow = useNarrow(root, RAIL_AT_REM);

const docked = computed(() => view.value === `document` && worthIt.value && !narrow.value && layout.markdownOutline.value);
// The rail's own control, so it is absent where it would promise something the pane cannot give.
const dockable = computed(() => view.value === `document` && worthIt.value && !narrow.value);
// "You are here" for when the rail isn't showing; doubles as the overlay outline's opener.
const current = computed(() =>
    view.value === `document` && worthIt.value && !docked.value ? outline.headings.value[outline.active.value]?.text : undefined,
);

const overlayOpen = ref(false);
// The kit's <Button> is a component, so its template ref is an instance, not the element the overlay hangs off: with
// the instance as anchor the panel had no document to open in, and the button did nothing. `$el` is its <button>.
const openerButton = ref<{ $el?: unknown }>();
const opener = computed(() => (openerButton.value?.$el instanceof HTMLElement ? openerButton.value.$el : undefined));
const jumpFromOverlay = (index: number): void => {
    overlayOpen.value = false;
    outline.jump(index);
};

// Overlay may open only while its opener exists: docking the rail, switching to Source, or widening past the
// threshold takes the button away. Also closes when the document changes underneath (reused tab).
// Watches "is there an opener", not the section name, or scrolling past a heading would close the panel too.
watch([() => current.value === undefined, () => path], () => (overlayOpen.value = false));
</script>

<template>
    <div ref="root" class="flex h-full min-h-0 flex-col">
        <!-- No bar of its own: three controls and a section name aren't a toolbar's worth, so they ride the breadcrumb instead of pushing prose down another row. -->
        <Teleport defer :to="`#${viewerActionsTarget(scope)}`">
            <!-- The current section opens the outline when the pane cannot dock it. -->
            <Button
                v-if="current !== undefined"
                ref="openerButton"
                size="small"
                tier="quiet"
                class="min-w-0"
                v-tooltip.bottom="t(`workspace.words.outline`)"
                @click="overlayOpen = !overlayOpen"
            >
                <Icon name="align-left" class="shrink-0 text-subtle max-md:text-base max-md:text-muted" aria-hidden="true" />
                <!-- Narrower than it was on its own bar, since this now shares a row with the tab strip; the glyph alone still opens the outline. -->
                <span class="max-w-32 truncate max-md:sr-only">{{ current }}</span>
            </Button>

            <button
                v-if="dockable"
                type="button"
                :class="ui.iconButton()"
                :aria-pressed="docked"
                v-tooltip.bottom="docked ? t(`workspace.markdownViewer.hideOutline`) : t(`workspace.markdownViewer.showOutline`)"
                :aria-label="docked ? t(`workspace.markdownViewer.hideOutline`) : t(`workspace.markdownViewer.showOutline`)"
                @click="layout.toggleMarkdownOutline()"
            >
                <Icon name="align-left" />
            </button>

            <!-- The way out, not half of a toggle: source is for what prose can't express (a blank line between blocks, a swallowed construct, a matched search line). -->
            <button
                type="button"
                :class="ui.iconButton()"
                :aria-pressed="view === `source`"
                v-tooltip.bottom="view === `source` ? t(`workspace.markdownViewer.backToDocument`) : t(`workspace.markdownViewer.viewMarkdownSource`)"
                :aria-label="view === `source` ? t(`workspace.markdownViewer.backToDocument`) : t(`workspace.markdownViewer.viewMarkdownSource`)"
                @click="view = view === `source` ? `document` : `source`"
            >
                <Icon :name="view === `source` ? `eye` : `code`" />
            </button>
        </Teleport>

        <div class="relative flex min-h-0 flex-1">
            <!-- A reading position is a hairline's worth of info, not a bar's; absent when the document fits its pane. -->
            <div
                v-if="view === `document` && outline.scrollable.value"
                class="pointer-events-none absolute left-0 top-0 z-10 h-px bg-link/60"
                :style="{ width: `${outline.progress.value * 100}%` }"
                aria-hidden="true"
            ></div>
            <template v-if="view === `document`">
                <!-- Scroller spans the whole pane, scrollbar at its edge, rail parked in padding rather than beside it. -->
                <div
                    ref="scroller"
                    class="ui-softscroll h-full min-w-0 flex-1 overflow-auto bg-canvas py-5 pl-12 max-md:pl-4"
                    :class="docked ? `pr-[18.5rem]` : `pr-6 max-md:pr-4`"
                    @click="editing ? onEditingClick($event) : onPreviewClick($event)"
                >
                    <!-- Reading and editing render the same document through the shared prose engine. -->
                    <!-- Full height: an empty or short file is then a click target the size of the pane, not one line at the top of it. -->
                    <MarkdownDocument
                        ref="surface"
                        :key="path"
                        v-model="doc"
                        :editable="editing"
                        save="none"
                        :decorate="decorate"
                        :label="path"
                        :placeholder="editing ? t(`workspace.markdownViewer.startTyping`) : t(`workspace.markdownViewer.emptyFile`)"
                        class="mx-auto min-h-full max-w-3xl"
                        @change="onChange"
                        @save="(value: string) => emit(`save`, value)"
                    />
                </div>
                <!-- Parked in that padding, outside the scroller, so it neither scrolls with the document nor slides with a wide table. -->
                <aside
                    v-if="docked"
                    class="absolute inset-y-0 flex w-72 flex-col bg-canvas py-5 pl-2 pr-2"
                    :style="{ right: `${outline.gutter.value}px` }"
                >
                    <MarkdownOutline :headings="outline.headings.value" :active="outline.active.value" @jump="outline.jump" />
                </aside>
            </template>
            <!-- The escape hatch, editable on exactly the same terms as the document above. -->
            <CodeView
                v-else
                ref="sourceView"
                :key="path"
                class="min-w-0 flex-1"
                :code="doc"
                :path="path"
                lang="markdown"
                :editable="editable === true"
                :scroll-to-line="line"
                @change="onChange"
                @save="(value) => emit(`save`, value)"
            />
        </div>

        <!-- Same outline, for panes that can't dock one (or a peek after the rail is off); anchored to the section button on desktop, a sheet on phone. -->
        <ResponsiveOverlay v-model="overlayOpen" :anchor="opener" :header="t(`workspace.words.outline`)" panel-class="max-h-[60vh] w-72 p-2">
            <MarkdownOutline :headings="outline.headings.value" :active="outline.active.value" @jump="jumpFromOverlay" />
        </ResponsiveOverlay>
    </div>
</template>

<style scoped>
/* A task box is a control, not a word: it never takes the text cursor. */
:deep(.md-task-box) {
    cursor: pointer;
}
</style>
