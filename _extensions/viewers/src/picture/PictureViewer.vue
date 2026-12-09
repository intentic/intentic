<script setup lang="ts">
import { ImageView } from "@intentic/extension-ui";
import { createWorkerCall, type WorkerCall } from "@intentic/extension-ui/worker";
import { onBeforeUnmount, ref, watch } from "vue";
import ViewerStatus from "../load/ViewerStatus.vue";
import { playableSource, renditionReady } from "../mediaControls.js";
import CannotShowPicture from "./CannotShowPicture.vue";
import { pictureSteps, type PictureStep } from "./pictureSteps.js";
import { decodeTiff, encodePngOnPage, type TiffAnswer } from "./tiff.js";

/* TIFF and HEIC, the pictures only Safari decodes: each way of drawing one is tried in turn (pictureSteps.ts) until one
   draws, the last being a Download button. Fetched as a streaming address, not bytes: a scan past the host's 25 MB blob
   cap still opens, and the daemon's rendition is that address with `playable` added. */

const { path, src } = defineProps<{ path: string; src: string }>();
const emit = defineEmits<{ download: [] }>();

// The address ImageView draws, once a way of drawing it produced one.
const shown = ref<string>();
const failed = ref(false);

// The ways still to try for this `src`, the attempt in flight's abort, the file's bytes once read (shared by `decode`
// and `original`), and the object URLs made for it, let go with it.
let steps: PictureStep[] = [];
let attempt: AbortController | undefined;
let bytes: Promise<Blob> | undefined;
let made: string[] = [];

const own = (blob: Blob): string => {
    const url = URL.createObjectURL(blob);
    made.push(url);
    return url;
};

const read = (signal: AbortSignal): Promise<Blob> => {
    bytes ??= fetch(src, { signal }).then((response) => {
        if (!response.ok) {
            throw new Error(`the picture answered ${response.status}`);
        }
        return response.blob();
    });
    return bytes;
};

// One decoder worker per pane, built on the first TIFF and ended with the pane. Where no worker can be built the page
// decodes it itself.
let decoder: WorkerCall<ArrayBuffer, TiffAnswer> | undefined;
const decode = async (blob: Blob): Promise<Blob> => {
    decoder ??= createWorkerCall<ArrayBuffer, TiffAnswer>(
        async () => new (await import(`./tiffWorker?worker`)).default(),
        (buffer) => ({ type: `pixels`, ...decodeTiff(buffer) }),
        { transfer: (buffer) => [buffer], final: () => true },
    );
    const answer = await decoder(await blob.arrayBuffer());
    return answer.type === `png` ? answer.png : encodePngOnPage(answer);
};

const tryStep = async (step: PictureStep, signal: AbortSignal): Promise<string | undefined> => {
    switch (step) {
        case `decode`:
            return own(await decode(await read(signal)));
        case `original`:
            // The bytes a decode already read, rather than reading them again.
            return bytes === undefined ? src : own(await bytes);
        case `rendition`: {
            const rendition = playableSource(src);
            return rendition !== undefined && (await renditionReady(rendition, signal)) ? rendition : undefined;
        }
    }
};

// Moves to the next way of drawing it: on mount, after one that produced nothing, and when ImageView couldn't decode
// what one produced.
const advance = async (): Promise<void> => {
    const signal = attempt?.signal;
    if (signal === undefined) {
        return;
    }
    shown.value = undefined;
    for (let step = steps.shift(); step !== undefined; step = steps.shift()) {
        // allow(silent-catch): a way that fails (an unsupported compression, no rendition here) hands over to the next
        const url = await tryStep(step, signal).catch(() => undefined);
        if (signal.aborted) {
            return;
        }
        if (url !== undefined) {
            shown.value = url;
            return;
        }
    }
    failed.value = true;
};

const letGo = (): void => {
    attempt?.abort();
    for (const url of made) {
        URL.revokeObjectURL(url);
    }
    made = [];
    bytes = undefined;
};

// A new address (another file, or this one rewritten) starts over from the first way.
watch(
    () => src,
    () => {
        letGo();
        attempt = new AbortController();
        steps = [...pictureSteps(path)];
        failed.value = false;
        void advance();
    },
    { immediate: true },
);

onBeforeUnmount(() => {
    letGo();
    decoder?.close();
});
</script>

<template>
    <CannotShowPicture v-if="failed" @download="emit(`download`)" />
    <ViewerStatus v-else :loading="shown === undefined">
        <ImageView v-if="shown" :src="shown" @error="advance" />
    </ViewerStatus>
</template>
