<!-- WHAT COMES OUT ON PAPER, page under page as the PDF that is sent has them (PrintSheet.vue). -->
<script setup lang="ts">
import type { PdfDocument } from "@intentic/ext-viewers/pdfjs";
import { loadChunk } from "@intentic/ui/chunk";
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount, shallowRef, watch } from "vue";
import PrintPage from "./PrintPage.vue";

const { turn, load, blank, gray, chosen } = defineProps<{
    /** Another number, and `load` has other pages; none yet at 0. */
    turn: number;
    load: () => Promise<ArrayBuffer>;
    /** The sheet its pages are to be on, until they are there; none where they will not come. */
    blank: { readonly width: number; readonly height: number } | undefined;
    gray: boolean;
    /** The pages that are printed; all where not said. */
    chosen: ReadonlySet<number> | undefined;
}>();
const emit = defineEmits<{
    /** How many there are, and whether they lie on their side; nothing where they cannot be read here. */
    read: [pages: { readonly count: number; readonly isWide: boolean } | undefined];
    /** The PDF asks for a password, and is no more read by a printer than here. */
    locked: [];
}>();

const t = useT();

interface Pages {
    readonly doc: PdfDocument;
    readonly size: { readonly width: number; readonly height: number };
}
const pages = shallowRef<Pages>();
const isUnread = shallowRef(false);

// pdf.js is two megabytes, and fetched once something is printed.
const read = async (): Promise<Pages> => {
    const [{ DOCUMENT_OPTIONS, loadPdfjsLib }, data] = await Promise.all([loadChunk(() => import(`@intentic/ext-viewers/pdfjs`)), load()]);
    const lib = await loadPdfjsLib();
    const doc = await lib.getDocument({ ...DOCUMENT_OPTIONS, data }).promise;
    const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
    return { doc, size: { width, height } };
};
const letGo = (them: Pages | undefined): void => void them?.doc.loadingTask.destroy();

let asked = 0;
watch(
    () => turn,
    async (now) => {
        if (now === 0) {
            return;
        }
        asked += 1;
        const mine = asked;
        let next: Pages | undefined;
        let isLocked = false;
        try {
            next = await read();
        } catch (error) {
            isLocked = error instanceof Error && error.name === `PasswordException`;
            console.warn(`print: no preview`, error);
        }
        if (mine !== asked) {
            letGo(next);
            return;
        }
        const was = pages.value;
        [pages.value, isUnread.value] = [next, next === undefined && !isLocked];
        letGo(was);
        if (isLocked) {
            emit(`locked`);
            return;
        }
        emit(`read`, next && { count: next.doc.numPages, isWide: next.size.width > next.size.height });
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    asked += 1;
    letGo(pages.value);
});
</script>

<template>
    <div
        data-print-pages
        class="overflow-y-auto overscroll-contain bg-canvas"
        tabindex="0"
        :aria-label="t(`local.browser.print.preview`)"
        role="region"
    >
        <p v-if="isUnread" class="flex h-full items-center justify-center p-6 text-center text-xs text-muted">
            {{ t(`local.browser.print.noPreview`) }}
        </p>
        <ol v-else class="mx-auto flex w-full max-w-md flex-col gap-3 p-5">
            <li v-if="pages === undefined && blank" class="w-full bg-white shadow-md" :style="{ aspectRatio: `${blank.width} / ${blank.height}` }" />
            <li v-for="number in pages?.doc.numPages ?? 0" :key="number" class="flex flex-col items-center gap-1.5">
                <PrintPage v-if="pages" :doc="pages.doc" :number="number" :size="pages.size" :gray="gray" :off="chosen?.has(number) === false" />
                <span v-if="pages && pages.doc.numPages > 1" class="text-2xs text-subtle tabular-nums">{{ number }}</span>
            </li>
        </ol>
    </div>
</template>
