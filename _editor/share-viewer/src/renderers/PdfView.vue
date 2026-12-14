<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, TouchManager } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { EventBus, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import { onBeforeUnmount, onMounted, ref } from "vue";
import StatusScreen from "../components/StatusScreen.vue";
import { DOCUMENT_OPTIONS, loadPdfjs } from "../pdf/pdfjs";

// A shared PDF, drawn by pdf.js rather than a browser plugin (most phones have none). Pages fit the width and scroll;
// only those near the screen are drawn, so a long PDF opens as fast as a short one; two fingers zoom about their
// midpoint, and a rotation or a wider window re-fits while the reader has not zoomed. Links out open a tab.

const { bytes } = defineProps<{ bytes: Uint8Array }>();
const t = useT();

const container = ref<HTMLDivElement>();
const pages = ref<HTMLDivElement>();
const failed = ref(false);
// How long pdf.js keeps the current pages stretched before it redraws them sharp, while a pinch is still going.
const ZOOM_REDRAW_MS = 400;

let task: PDFDocumentLoadingTask | undefined;
let viewer: PDFViewer | undefined;
let touch: TouchManager | undefined;
let resize: ResizeObserver | undefined;
const stop = new AbortController();

const once = (bus: EventBus, name: string): Promise<void> =>
    new Promise((resolve) => {
        bus.on(name, () => resolve(), { once: true });
    });

const show = async (host: HTMLDivElement, pagesHost: HTMLDivElement): Promise<void> => {
    const { lib, viewer: viewerLib } = await loadPdfjs();
    const bus = new viewerLib.EventBus();
    const links = new viewerLib.PDFLinkService({ eventBus: bus, externalLinkTarget: viewerLib.LinkTarget.BLANK, externalLinkRel: `noopener noreferrer nofollow` });
    viewer = new viewerLib.PDFViewer({
        container: host,
        viewer: pagesHost,
        eventBus: bus,
        linkService: links,
        annotationMode: lib.AnnotationMode.ENABLE,
        annotationEditorMode: lib.AnnotationEditorType.DISABLE,
        removePageBorders: true,
    });
    links.setViewer(viewer);
    const current = viewer;
    touch = new lib.TouchManager({
        container: host,
        signal: stop.signal,
        onPinching: (origin: [number, number], previous: number, distance: number, dx: number, dy: number) => {
            current.updateScale({ drawingDelay: ZOOM_REDRAW_MS, scaleFactor: distance / previous, origin, pan: [dx, dy] });
        },
    });
    // pdf.js hands the data to its worker, which detaches it: a copy, so Download still has the bytes.
    task = lib.getDocument({ ...DOCUMENT_OPTIONS, data: bytes.slice() });
    const pdf: PDFDocumentProxy = await task.promise;
    const laidOut = once(bus, `pagesinit`);
    current.setDocument(pdf);
    links.setDocument(pdf);
    await laidOut;
    current.currentScaleValue = `page-width`;
    resize = new ResizeObserver(() => {
        if (current.currentScaleValue === `page-width`) {
            current.currentScaleValue = `page-width`;
        }
    });
    resize.observe(host);
};

onMounted(async () => {
    if (container.value === undefined || pages.value === undefined) {
        return;
    }
    try {
        await show(container.value, pages.value);
    } catch (error) {
        failed.value = true;
        console.warn(`share-viewer: pdf.js could not draw this PDF`, error);
    }
});

onBeforeUnmount(() => {
    stop.abort();
    resize?.disconnect();
    viewer?.cleanup();
    void task?.destroy();
    touch?.destroy();
});
</script>

<template>
    <StatusScreen v-if="failed" :title="t(`viewer.file.pdfFailed`)" muted />
    <!-- pdf.js needs its scroll container positioned absolutely. -->
    <div v-show="!failed" ref="container" class="pdf-reader absolute inset-0 overflow-auto bg-overlay [touch-action:pan-x_pan-y]">
        <div ref="pages" class="pdfViewer" />
    </div>
</template>

<style>
/* Pages sit on the overlay ground with a hairline of their own, the way paper sits on a desk. */
.pdf-reader .pdfViewer .page {
    margin: 0.75rem auto;
    box-shadow: 0 0 0 1px var(--color-line);
}
</style>
