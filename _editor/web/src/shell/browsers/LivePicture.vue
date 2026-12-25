<!-- The live picture on the stage: castd's, drawn by the decode worker (mediaPicture), or an older daemon's and the demo's,
     video with a sharp still over it or whole images (videoSink). The same box, so a click aims the same on either; it is
     the picture's own size at the top-left when full bleed (pictureFit.ts), the whole frame otherwise. Hands the stage the
     element painting, which every pointer handler measures against (viewportCoords). -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { BrowserView } from "../../features/browsers/useBrowserView";
import { usePixelSnap } from "../../models/browsers/media/pixelSnap";

const props = defineProps<{
    view: BrowserView;
    box: { readonly width: string; readonly height: string; readonly left?: string; readonly top?: string } | undefined;
}>();
const emit = defineEmits<{ picture: [element: HTMLElement | undefined] }>();

const canvasEl = ref<HTMLCanvasElement | null>(null);
const stillEl = ref<HTMLCanvasElement | null>(null);
const mediaEl = ref<HTMLCanvasElement | null>(null);
// Whichever is painting.
const picture = computed<HTMLElement | undefined>(() => mediaEl.value ?? canvasEl.value ?? undefined);
watch(picture, (element) => emit(`picture`, element), { immediate: true });
// The canvases mount/unmount with the picture kind; the decoders outlive them, so they're connected here.
watch([canvasEl, stillEl], ([canvas, still]) => props.view.attachCanvases(canvas, still));
watch(mediaEl, (canvas) => props.view.media?.attach(canvas));
// castd's picture is the stage's device pixels; its canvas starts on one, so text stays pixel-exact.
const mediaSnap = usePixelSnap(
    mediaEl,
    computed(() => props.view.media?.painted.value),
);
</script>

<template>
    <div v-if="view.kind.value" class="absolute left-0 top-0" :class="box ? '' : 'h-full w-full'" :style="box">
        <canvas v-if="view.kind.value === 'media'" ref="mediaEl" class="absolute inset-0 h-full w-full object-contain" :style="mediaSnap" />
        <template v-else>
            <canvas ref="canvasEl" class="absolute inset-0 h-full w-full object-contain" />
            <canvas ref="stillEl" class="pointer-events-none absolute inset-0 h-full w-full object-contain" />
        </template>
    </div>
</template>
