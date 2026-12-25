<script setup lang="ts">
import { useDevice } from "@intentic/extension-ui";
import { onMounted, onUnmounted, ref, watch } from "vue";
import { fitPages, keepFitted } from "./docxFit.js";
import { t } from "./i18n.js";
import ViewerStatus from "./load/ViewerStatus.vue";
import { useViewerLoad } from "./load/useViewerLoad.js";
import { swapChildren } from "./load/liveSwap.js";

/* DOCX preview: renders a Word document into HTML via docx-preview (lazy-imported so its ~jszip payload stays out of the initial bundle). */

const { blob } = defineProps<{ blob: Blob }>();

// A phone reads the document at its own width, as a word processor's reading view does: the page fitted to it whole is
// print at a third of its size.
const { mobile } = useDevice();
const REFLOWED = { ignoreWidth: true, ignoreHeight: true, breakPages: false };

const container = ref<HTMLElement>();
const { loading, error, stale, start, drawn } = useViewerLoad(() => t(`common.couldNotRenderDocument`));

const render = async (source: Blob): Promise<void> => {
    const host = container.value;
    if (host === undefined) {
        return;
    }
    // Drawn aside and swapped in whole: a file read mid-write throws here and leaves the last rendering (liveSwap.ts).
    const refresh = drawn();
    await start(async (isLatest) => {
        const swapped = await swapChildren(
            host,
            async (staging) => {
                const { renderAsync } = await import("docx-preview");
                if (!isLatest()) {
                    return false;
                }
                await renderAsync(source, staging, undefined, mobile.value ? REFLOWED : {});
                return isLatest();
            },
            refresh,
        );
        if (swapped && !mobile.value) {
            fitPages(host);
        }
    });
};

// Parses on the main thread; a file past the editor's BLOB_CONFIRM_BYTES reaches it only on the reader's word. If a huge
// .docx janks the UI, move the parse into a ?worker module (Vite supports it out of the box).
let unfit: (() => void) | undefined;
onMounted(() => {
    if (container.value !== undefined && !mobile.value) {
        unfit = keepFitted(container.value);
    }
    void render(blob);
});
onUnmounted(() => unfit?.());
watch(
    () => blob,
    (next) => void render(next),
);
</script>

<template>
    <div class="relative h-full min-h-0">
        <div ref="container" class="docx-host h-full overflow-auto" :class="mobile ? `docx-reflowed bg-white` : `bg-muted/20`"></div>
        <ViewerStatus overlay :loading="loading" :error="error" :stale="stale" />
    </div>
</template>

<style scoped>
/* docx-preview centers its own white "pages" in a wrapper; give the gutter a little breathing room. A page wider than
   the pane (fit stops at half size) starts at the left edge, where a scroll can reach it, rather than centred and cut. */
.docx-host :deep(.docx-wrapper) {
    padding: 1.5rem 0;
    background: transparent;
    align-items: safe center;
}
/* On a phone: one sheet the width of the screen, with a reader's margins in place of the paper's. */
.docx-reflowed :deep(.docx-wrapper) {
    display: block;
    padding: 0;
}
.docx-reflowed :deep(section.docx) {
    margin: 0;
    padding: 1.25rem 1rem !important;
    box-shadow: none;
    overflow-wrap: break-word;
}
/* A table keeps the widths it was given and scrolls by itself, rather than taking the text sideways with it. */
.docx-reflowed :deep(table) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
}
.docx-reflowed :deep(img) {
    max-width: 100%;
    height: auto !important;
}
</style>
