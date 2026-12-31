<!-- ONE PAGE OF WHAT IS PRINTED (PrintPreview.vue), drawn while it is in sight or nearly: a book has hundreds, and each is a
     picture as large as it is seen. -->
<script setup lang="ts">
import type { PdfDocument } from "@intentic/ext-viewers/pdfjs";
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";

const { doc, number, size, gray, off } = defineProps<{
    doc: PdfDocument;
    number: number;
    /** The first page's, until this one has said its own. */
    size: { readonly width: number; readonly height: number };
    gray: boolean;
    /** It is not among those that are printed. */
    off: boolean;
}>();

const place = useTemplateRef<HTMLElement>(`place`);
const canvas = useTemplateRef<HTMLCanvasElement>(`canvas`);
const own = ref<{ readonly width: number; readonly height: number }>();
const isNear = ref(false);

let drawing = 0;
const draw = async (): Promise<void> => {
    drawing += 1;
    const mine = drawing;
    const [to, box] = [canvas.value, place.value?.clientWidth ?? 0];
    if (to === null || box === 0) {
        return;
    }
    if (!isNear.value) {
        to.width = 0;
        return;
    }
    const page = await doc.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (box * window.devicePixelRatio) / width });
    // What was there stays until all of the page that takes its place is drawn.
    const next = document.createElement(`canvas`);
    [next.width, next.height] = [Math.round(viewport.width), Math.round(viewport.height)];
    await page.render({ canvas: next, viewport, intent: `print` }).promise;
    if (mine !== drawing) {
        return;
    }
    own.value = { width, height };
    [to.width, to.height] = [next.width, next.height];
    to.getContext(`2d`)?.drawImage(next, 0, 0);
};
const redraw = (): void => {
    const asked = draw();
    const mine = drawing;
    // One whose document another took the place of fails, and is asked for again.
    asked.catch((error: unknown) => mine === drawing && console.warn(`print: page ${String(number)} was not drawn`, error));
};
watch([() => doc, isNear], redraw);

let sight: IntersectionObserver | undefined;
onMounted(() => {
    const root = place.value?.closest(`[data-print-pages]`);
    sight = new IntersectionObserver((entries) => (isNear.value = entries.at(-1)?.isIntersecting === true), { root, rootMargin: `100% 0px` });
    if (place.value !== null) {
        sight.observe(place.value);
    }
});
onBeforeUnmount(() => {
    drawing += 1;
    sight?.disconnect();
});
</script>

<template>
    <div
        ref="place"
        class="w-full bg-white shadow-md"
        :class="[gray ? `grayscale` : ``, off ? `opacity-30` : ``]"
        :style="{ aspectRatio: `${(own ?? size).width} / ${(own ?? size).height}` }"
    >
        <canvas ref="canvas" class="block size-full" />
    </div>
</template>
