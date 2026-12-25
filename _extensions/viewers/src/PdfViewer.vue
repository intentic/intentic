<script setup lang="ts">
import { Button, Icon, SearchBar, ui, useDevice } from "@intentic/extension-ui";
import type { PDFDocumentLoadingTask, TouchManager } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { t } from "./i18n.js";
import ViewerStatus from "./load/ViewerStatus.vue";
import { useViewerLoad } from "./load/useViewerLoad.js";
import { chord, isApple, pageFromInput, primaryHeld, wheelZoom, zoomPercent } from "./pdfjs/pdfControls.js";
import { DOCUMENT_OPTIONS, loadPdfjs, type Pdfjs } from "./pdfjs/pdfjs.js";

/* PDF reader, drawn by pdf.js rather than the browser's PDF plugin: the same reader in every webview (WebKitGTK and
   Android have no plugin at all), with its controls in one small bar over the pages instead of a second toolbar under
   the pane's own. Pages are drawn only near the screen, so a long PDF opens as fast as a short one; text is
   selectable and found across the whole document; links work, internal ones in place.

   A PDF rewritten while open (an agent producing it) is parsed whole before it replaces the one on screen, which keeps
   its zoom and scroll; one read mid-write fails to parse and leaves the last good one up, marked stale (useViewerLoad).
   Print takes the PDF's own bytes to the browser's PDF printing (printRendered.ts reads `data-print-pdf`). */

const { blob } = defineProps<{ blob: Blob }>();
defineEmits<{ download: [] }>();

// Under a finger the page has the whole width, and pinch and double tap zoom it: the bar keeps the page and the search.
const { coarse } = useDevice();
// How far a double tap steps in: a printed line, at the width of a phone, comes up to reading size.
const TAP_ZOOM = 2.2;

const PDF = `application/pdf`;
// How long pdf.js keeps the current pages stretched before it redraws them sharp, while a zoom gesture is still going.
const ZOOM_REDRAW_MS = 400;
// pdf.js's preset scales: `auto` fits the width up to 125%, so a wide pane does not blow a page up past reading size.
type Preset = `auto` | `page-width` | `page-fit`;
const PRESETS: ReadonlySet<string> = new Set([`auto`, `page-width`, `page-fit`]);

const root = ref<HTMLDivElement>();
const container = ref<HTMLDivElement>();
const pagesHost = ref<HTMLDivElement>();
const findBar = ref<InstanceType<typeof SearchBar>>();
const passwordInput = ref<HTMLInputElement>();

const { loading, error, stale, start } = useViewerLoad(() => t(`pdfViewer.couldNotRead`));

const pageCount = ref(0);
const pageNumber = ref(1);
// What the page field shows: the page in view, except while the reader is typing in it.
const pageDraft = ref(`1`);
const pageEditing = ref(false);
const scale = ref(1);
const preset = ref<string>(`auto`);
const printUrl = ref<string>();

const findOpen = ref(false);
const findQuery = ref(``);
const findMatchCase = ref(false);
const findState = ref<number>();
const findMatches = ref({ current: 0, total: 0 });

// A PDF that asked for its password: the answer goes back to the same open, which then carries on.
const password = ref<{ readonly incorrect: boolean; readonly answer: (value: string) => void }>();
const passwordDraft = ref(``);

interface Session {
    readonly lib: Pdfjs[`lib`];
    readonly viewerLib: Pdfjs[`viewer`];
    readonly viewer: PDFViewer;
    readonly bus: EventBus;
    readonly links: PDFLinkService;
    readonly find: PDFFindController;
    readonly touch: TouchManager;
    readonly stop: AbortController;
}

// Made on the first document and kept for every one after it, so a refresh swaps the document under the same viewer.
let session: Session | undefined;
// The document on screen, and one still opening (a slow parse, or one waiting for its password).
let shown: PDFDocumentLoadingTask | undefined;
let opening: PDFDocumentLoadingTask | undefined;

let resolveMounted: (host: HTMLDivElement) => void = () => undefined;
const mounted = new Promise<HTMLDivElement>((resolve) => {
    resolveMounted = resolve;
});
onMounted(() => {
    if (container.value !== undefined) {
        resolveMounted(container.value);
    }
});

const makeSession = (pdfjs: Pdfjs, host: HTMLDivElement, pages: HTMLDivElement): Session => {
    const { lib, viewer: viewerLib } = pdfjs;
    const stop = new AbortController();
    const { signal } = stop;
    const bus = new viewerLib.EventBus();
    const links = new viewerLib.PDFLinkService({
        eventBus: bus,
        externalLinkTarget: viewerLib.LinkTarget.BLANK,
        externalLinkRel: `noopener noreferrer nofollow`,
    });
    const find = new viewerLib.PDFFindController({ eventBus: bus, linkService: links });
    const viewer = new viewerLib.PDFViewer({
        container: host,
        viewer: pages,
        eventBus: bus,
        linkService: links,
        findController: find,
        // Links and form appearances drawn; nothing editable, since nothing here writes the file back.
        annotationMode: lib.AnnotationMode.ENABLE,
        annotationEditorMode: lib.AnnotationEditorType.DISABLE,
        enableAutoLinking: true,
        // The border fit-to-width leaves room for is a tenth of a phone's width.
        removePageBorders: coarse.value,
    });
    links.setViewer(viewer);
    bus.on(
        `pagechanging`,
        ({ pageNumber: next }: { pageNumber: number }) => {
            pageNumber.value = next;
        },
        { signal },
    );
    bus.on(
        `scalechanging`,
        ({ scale: next, presetValue }: { scale: number; presetValue?: string }) => {
            scale.value = next;
            preset.value = presetValue ?? String(next);
        },
        { signal },
    );
    bus.on(
        `updatefindmatchescount`,
        ({ matchesCount }: { matchesCount: { current: number; total: number } }) => {
            findMatches.value = matchesCount;
        },
        { signal },
    );
    bus.on(
        `updatefindcontrolstate`,
        ({ state, matchesCount }: { state: number; matchesCount?: { current: number; total: number } }) => {
            findState.value = state;
            if (matchesCount !== undefined) {
                findMatches.value = matchesCount;
            }
        },
        { signal },
    );
    // Two fingers zoom about their midpoint and pan with it; one finger is the container's own scroll.
    const touch = new lib.TouchManager({
        container: host,
        signal,
        onPinching: (origin: [number, number], previous: number, distance: number, dx: number, dy: number) => {
            viewer.updateScale({ drawingDelay: ZOOM_REDRAW_MS, scaleFactor: distance / previous, origin, pan: [dx, dy] });
        },
    });
    return { lib, viewerLib, viewer, bus, links, find, touch, stop };
};

const once = (bus: EventBus, name: string): Promise<void> =>
    new Promise((resolve) => {
        bus.on(name, () => resolve(), { once: true });
    });

const setPrintUrl = (source: Blob): void => {
    if (printUrl.value !== undefined) {
        URL.revokeObjectURL(printUrl.value);
    }
    printUrl.value = URL.createObjectURL(source.type === PDF ? source : new Blob([source], { type: PDF }));
};

// The parsed document goes on screen: in place of the last one, at its zoom and scroll, when this is a refresh.
const show = async (pdfjs: Pdfjs, task: PDFDocumentLoadingTask, source: Blob, isLatest: () => boolean): Promise<void> => {
    const host = await mounted;
    const pdf = await task.promise;
    if (!isLatest() || pagesHost.value === undefined) {
        void task.destroy();
        return;
    }
    const current = session ?? makeSession(pdfjs, host, pagesHost.value);
    session = current;
    const kept = shown === undefined ? undefined : { preset: current.viewer.currentScaleValue, top: host.scrollTop, left: host.scrollLeft };
    const laidOut = once(current.bus, `pagesinit`);
    current.viewer.setDocument(pdf);
    current.links.setDocument(pdf);
    const previous = shown;
    shown = task;
    if (opening === task) {
        opening = undefined;
    }
    void previous?.destroy();
    await laidOut;
    current.viewer.currentScaleValue = kept?.preset ?? `auto`;
    if (kept !== undefined) {
        host.scrollTop = kept.top;
        host.scrollLeft = kept.left;
    }
    pageCount.value = pdf.numPages;
    setPrintUrl(source);
    if (findOpen.value && findQuery.value !== ``) {
        dispatchFind(``);
    }
};

watch(
    () => blob,
    (next) =>
        void start(async (isLatest) => {
            const pdfjs = await loadPdfjs();
            // pdf.js takes the buffer over to its worker, so it gets a copy and the blob stays whole for printing.
            const data = new Uint8Array(await next.arrayBuffer());
            if (!isLatest()) {
                return;
            }
            void opening?.destroy();
            const task = pdfjs.lib.getDocument({ ...DOCUMENT_OPTIONS, data });
            opening = task;
            task.onPassword = (answer: (value: string) => void, reason: number): void => {
                if (isLatest()) {
                    passwordDraft.value = ``;
                    password.value = { incorrect: reason === pdfjs.lib.PasswordResponses.INCORRECT_PASSWORD, answer };
                    void nextTick(() => passwordInput.value?.focus());
                }
            };
            try {
                await task.promise;
            } catch (caught) {
                void task.destroy();
                if (isLatest()) {
                    password.value = undefined;
                    throw new Error(caught instanceof pdfjs.lib.InvalidPDFException ? t(`pdfViewer.notAPdf`) : t(`pdfViewer.couldNotRead`), { cause: caught });
                }
                return;
            }
            if (!isLatest()) {
                void task.destroy();
                return;
            }
            password.value = undefined;
            await show(pdfjs, task, next, isLatest);
        }),
    { immediate: true },
);

const submitPassword = (): void => {
    const asked = password.value;
    password.value = undefined;
    asked?.answer(passwordDraft.value);
};

// A pane resized (a sidebar dragged, the window) keeps a preset fit fitting; a chosen percentage stays as it is. The
// reader's root is watched, not the scrolling box, whose width moves with its own scrollbar and would refit in a loop.
let resizes: ResizeObserver | undefined;
watch(root, (element) => {
    resizes?.disconnect();
    if (element === undefined) {
        return;
    }
    resizes = new ResizeObserver(() => {
        if (session !== undefined && pageCount.value > 0 && PRESETS.has(preset.value)) {
            session.viewer.currentScaleValue = preset.value;
        }
    });
    resizes.observe(element);
});

watch(pageNumber, (next) => {
    if (!pageEditing.value) {
        pageDraft.value = String(next);
    }
});

// The typed page is gone to when the field is left (Enter leaves it, Escape leaves it unchanged), and only if it names
// another page than the one in view.
const endPageEdit = (): void => {
    pageEditing.value = false;
    const target = pageFromInput(pageDraft.value, pageCount.value);
    if (target !== undefined && target !== pageNumber.value && session !== undefined) {
        session.viewer.currentPageNumber = target;
    }
    pageDraft.value = String(target ?? pageNumber.value);
};

// Typed over rather than added to: on a phone's number pad nobody clears a field first.
const onPageFocus = (event: FocusEvent): void => {
    pageEditing.value = true;
    if (event.target instanceof HTMLInputElement) {
        event.target.select();
    }
};

const leavePageField = (event: KeyboardEvent, keep: boolean): void => {
    if (!keep) {
        pageDraft.value = String(pageNumber.value);
    }
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
    container.value?.focus();
};

const zoomBy = (steps: number): void => session?.viewer.updateScale({ steps });
const fit = (to: Preset): void => {
    if (session !== undefined) {
        session.viewer.currentScaleValue = to;
    }
};

// Ctrl/⌘ with the wheel (or a trackpad pinch, which the browser reports as one) zooms about the pointer; the wheel alone
// scrolls the pages, as in any document.
const onWheel = (event: WheelEvent): void => {
    // allow(modifier-tiers): a trackpad pinch reaches the page as Ctrl+wheel on every platform, a Mac's included, and ⌘
    // with the wheel is a Mac's own zoom; no text field is under the pages to lose a chord.
    if (!(event.ctrlKey || event.metaKey) || session === undefined) {
        return;
    }
    event.preventDefault();
    const zoom = wheelZoom(event.deltaY, event.deltaMode);
    if (zoom !== undefined) {
        session.viewer.updateScale({ ...zoom, drawingDelay: ZOOM_REDRAW_MS, origin: [event.clientX, event.clientY] });
    }
};

const onDoubleTap = (event: MouseEvent): void => {
    if (!coarse.value || session === undefined) {
        return;
    }
    if (PRESETS.has(preset.value)) {
        session.viewer.updateScale({ scaleFactor: TAP_ZOOM, origin: [event.clientX, event.clientY] });
        return;
    }
    fit(`auto`);
};

const dispatchFind = (type: `` | `again`, previous = false): void => {
    session?.bus.dispatch(`find`, {
        source: null,
        type,
        query: findQuery.value,
        caseSensitive: findMatchCase.value,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
    });
};

const openFind = async (): Promise<void> => {
    const reopened = !findOpen.value && findQuery.value !== ``;
    findOpen.value = true;
    await nextTick();
    findBar.value?.focus(true);
    // Closing cleared the highlights; the words kept in the field light up again.
    if (reopened) {
        dispatchFind(``);
    }
};

const closeFind = (): void => {
    findOpen.value = false;
    findState.value = undefined;
    findMatches.value = { current: 0, total: 0 };
    session?.bus.dispatch(`findbarclose`, { source: null });
    container.value?.focus();
};

watch([findQuery, findMatchCase], () => dispatchFind(``));

const findSummary = computed((): string => {
    if (findQuery.value === `` || session === undefined) {
        return ``;
    }
    if (findState.value === session.viewerLib.FindState.NOT_FOUND) {
        return t(`pdfViewer.noMatches`);
    }
    if (findState.value === session.viewerLib.FindState.PENDING || findMatches.value.total === 0) {
        return `…`;
    }
    return t(`pdfViewer.matchPosition`, { current: findMatches.value.current, total: findMatches.value.total });
});

// Inside the reader, the chords that would otherwise zoom the whole app or open the webview's find act on the PDF.
const apple = isApple();
const keys = (key: string): string => chord(key, apple, t(`pdfViewer.ctrl`));
const onKeyDown = (event: KeyboardEvent): void => {
    if (!primaryHeld(event, apple) || event.altKey || pageCount.value === 0) {
        return;
    }
    const key = event.key.toLowerCase();
    if (key === `f`) {
        void openFind();
    } else if (key === `+` || key === `=`) {
        zoomBy(1);
    } else if (key === `-` || key === `_`) {
        zoomBy(-1);
    } else if (key === `0`) {
        fit(`auto`);
    } else {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
};

const percent = computed(() => zoomPercent(scale.value));
const ready = computed(() => pageCount.value > 0 && !loading.value && error.value === undefined);

onBeforeUnmount(() => {
    resizes?.disconnect();
    session?.stop.abort();
    session?.touch.destroy();
    session?.viewer.setDocument(null);
    session = undefined;
    void opening?.destroy();
    void shown?.destroy();
    if (printUrl.value !== undefined) {
        URL.revokeObjectURL(printUrl.value);
    }
});
</script>

<template>
    <!-- On a phone the pages take the whole width, no bar beside them (the pill at the foot says which page it is), and make
         room for the find bar, which hid the match it had just scrolled to. -->
    <div
        ref="root"
        class="pdf-reader group/bar relative h-full min-h-0 overflow-hidden bg-muted/20"
        :data-print-pdf="ready ? printUrl : undefined"
        @keydown="onKeyDown"
    >
        <div
            ref="container"
            class="absolute touch-pan-x touch-pan-y overflow-auto outline-none"
            :class="coarse ? [`scrollbar-none inset-x-0 bottom-0`, findOpen ? `top-16` : `top-0`] : `ui-softscroll inset-0`"
            tabindex="0"
            data-quiet-focus
            role="document"
            :aria-label="t(`pdfViewer.document`)"
            @wheel="onWheel"
            @dblclick="onDoubleTap"
        >
            <div ref="pagesHost" class="pdfViewer pdf-pages"></div>
        </div>

        <ViewerStatus overlay :loading="loading" :error="error" :stale="stale" />

        <form
            v-if="password"
            class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-canvas px-6 text-center"
            @submit.prevent="submitPassword"
        >
            <Icon name="lock" class="text-2xl text-muted" />
            <p class="text-sm" :class="password.incorrect ? `text-danger` : `text-content`">
                {{ password.incorrect ? t(`pdfViewer.passwordIncorrect`) : t(`pdfViewer.passwordNeeded`) }}
            </p>
            <div class="flex items-center gap-2">
                <input
                    ref="passwordInput"
                    v-model="passwordDraft"
                    type="password"
                    autocomplete="off"
                    :class="ui.input({ size: `sm` }, `w-56`)"
                    :aria-label="t(`pdfViewer.password`)"
                />
                <Button type="submit" tier="accent" size="small">{{ t(`pdfViewer.open`) }}</Button>
            </div>
            <Button tier="boring" size="small" @click="$emit(`download`)">
                <Icon name="download" class="text-xs" /> {{ t(`pdfViewer.download`) }}
            </Button>
        </form>

        <!-- Find across every page, where a find box sits in any reader: the pane's top-right corner. -->
        <div
            v-if="findOpen && ready"
            role="search"
            class="absolute right-3 top-2 z-20 flex items-center rounded-lg border border-line bg-card/95 p-1 shadow-sm backdrop-blur"
            :class="{ 'left-3': coarse }"
        >
            <SearchBar
                ref="findBar"
                v-model="findQuery"
                v-model:match-case="findMatchCase"
                variant="field"
                :dense="!coarse"
                :class="coarse ? `w-full` : `w-80`"
                :placeholder="t(`pdfViewer.findPlaceholder`)"
                :aria-label="t(`pdfViewer.find`)"
                @keydown.enter.prevent="dispatchFind(`again`, $event.shiftKey)"
                @keydown.esc.prevent.stop="closeFind"
            >
                <template #controls>
                    <span class="min-w-12 px-1 text-center text-2xs tabular-nums text-muted" aria-live="polite">{{ findSummary }}</span>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: coarse ? `lg` : `xs` })"
                        :disabled="findMatches.total === 0"
                        :aria-label="t(`pdfViewer.previousMatch`)"
                        v-tooltip.bottom="{ title: t(`pdfViewer.previousMatch`), keys: `⇧↵` }"
                        @click="dispatchFind(`again`, true)"
                    >
                        <Icon name="chevron-up" class="text-xs" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: coarse ? `lg` : `xs` })"
                        :disabled="findMatches.total === 0"
                        :aria-label="t(`pdfViewer.nextMatch`)"
                        v-tooltip.bottom="{ title: t(`pdfViewer.nextMatch`), keys: `↵` }"
                        @click="dispatchFind(`again`)"
                    >
                        <Icon name="chevron-down" class="text-xs" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: coarse ? `lg` : `xs` })"
                        :aria-label="t(`pdfViewer.closeFind`)"
                        @click="closeFind"
                    >
                        <Icon name="times" class="text-xs" />
                    </button>
                </template>
            </SearchBar>
        </div>

        <!-- The reader's whole toolbar: page, zoom, fit and find, dimmed until the pointer is over the pages, as the image
             viewer's zoom bar is. -->
        <div v-if="ready && coarse && !findOpen" class="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-3">
            <div class="pointer-events-auto flex items-center rounded-full border border-line bg-card/95 text-sm text-muted shadow-sm backdrop-blur">
                <label v-if="pageCount > 1" class="flex min-h-11 items-center gap-1 pl-4 pr-1 tabular-nums">
                    <input
                        v-model="pageDraft"
                        inputmode="numeric"
                        enterkeyhint="go"
                        class="w-8 bg-transparent text-right text-content outline-none"
                        :aria-label="t(`pdfViewer.page`)"
                        @focus="onPageFocus"
                        @blur="endPageEdit"
                        @keydown.enter.prevent="leavePageField($event, true)"
                    />
                    <span>/ {{ pageCount }}</span>
                </label>
                <button type="button" :class="ui.iconButton({ size: `xl`, round: true })" :aria-label="t(`pdfViewer.find`)" @click="openFind">
                    <Icon name="search" class="text-base" />
                </button>
            </div>
        </div>
        <div v-else-if="ready && !coarse" class="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-2">
            <div
                class="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-line bg-card/90 px-1 py-0.5 text-2xs text-muted opacity-60 shadow-sm backdrop-blur transition-opacity focus-within:opacity-100 group-hover/bar:opacity-100"
            >
                <input
                    v-model="pageDraft"
                    inputmode="numeric"
                    :class="ui.input({ size: `inline` }, `w-10 text-center tabular-nums text-content`)"
                    :aria-label="t(`pdfViewer.page`)"
                    @focus="pageEditing = true"
                    @blur="endPageEdit"
                    @keydown.enter.prevent="leavePageField($event, true)"
                    @keydown.esc.prevent="leavePageField($event, false)"
                />
                <span class="pr-1 tabular-nums">/ {{ pageCount }}</span>
                <span class="mx-0.5 h-3.5 w-px bg-line"></span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `text-sm leading-none`)"
                    :aria-label="t(`pdfViewer.zoomOut`)"
                    v-tooltip.top="{ title: t(`pdfViewer.zoomOut`), keys: keys(`−`) }"
                    @mousedown.prevent
                    @click="zoomBy(-1)"
                >
                    −
                </button>
                <span class="w-10 text-center tabular-nums text-content">{{ percent }}%</span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `text-sm leading-none`)"
                    :aria-label="t(`pdfViewer.zoomIn`)"
                    v-tooltip.top="{ title: t(`pdfViewer.zoomIn`), keys: keys(`+`) }"
                    @mousedown.prevent
                    @click="zoomBy(1)"
                >
                    +
                </button>
                <span class="mx-0.5 h-3.5 w-px bg-line"></span>
                <!-- allow(recipes): "WIDTH" AND "PAGE" ARE WORDS in the zoom bar's row of xs glyphs, as "fit" and "1:1" are in the
                     image viewer's: the row's height and hover plate, the box widened to the word. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `w-auto px-1.5`)"
                    :disabled="preset === `page-width`"
                    v-tooltip.top="t(`pdfViewer.fitWidth`)"
                    @mousedown.prevent
                    @click="fit(`page-width`)"
                >
                    {{ t(`pdfViewer.width`) }}
                </button>
                <!-- allow(recipes): a word in the zoom bar, as above. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `w-auto px-1.5`)"
                    :disabled="preset === `page-fit`"
                    v-tooltip.top="t(`pdfViewer.fitPage`)"
                    @mousedown.prevent
                    @click="fit(`page-fit`)"
                >
                    {{ t(`pdfViewer.wholePage`) }}
                </button>
                <span class="mx-0.5 h-3.5 w-px bg-line"></span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` })"
                    :aria-label="t(`pdfViewer.find`)"
                    v-tooltip.top="{ title: t(`pdfViewer.find`), keys: keys(`F`) }"
                    @mousedown.prevent
                    @click="openFind"
                >
                    <Icon name="search" class="text-xs" />
                </button>
            </div>
        </div>
    </div>
</template>

<style scoped>
/* pdf.js lays out and styles the pages itself (its stylesheet, scoped to .pdf-reader by pdfjs.ts), each inside a
   transparent border its fit-to-width leaves room for. These give a page the paper look of the other document viewers
   (DocumentPaper), on the drawing inside that border, and room above the first page and below the last, so the control
   bar never sits on a page's foot. pdf.js's own rules are unlayered, so these are too. */
.pdf-pages {
    padding: 8px 0 56px;
}

.pdf-pages :deep(.canvasWrapper) {
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.28);
}
</style>
