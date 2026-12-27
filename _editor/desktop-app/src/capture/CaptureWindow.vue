<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, shallowRef } from "vue";
import { CAPTURE_EVENT, drawn, readPicture, readScene, type Scene } from "./capture";
import CaptureCard from "./CaptureCard.vue";
import CapturePill from "./CapturePill.vue";
import CaptureScreen from "./CaptureScreen.vue";
import { clearForCardShadow } from "../cardShadow";

/* A WINDOW OF THE PRINT SCREEN KEY'S (src-tauri/src/shell/capture.rs, capture.ts). It is kept from one press to the next and
   draws what the app says there is now: a monitor standing still, what was taken, a recording's buttons, or nothing. The
   window is clear where WebKit can draw one (cardShadow.ts), and shown by the app when this has drawn what goes in it. */

const isClear = clearForCardShadow();

const scene = shallowRef<Scene | null>(null);
const picture = shallowRef<ArrayBuffer>();

// One reading at a time, and another behind it where something changed meanwhile.
let isReading = false;
let isStale = false;
const read = async (): Promise<void> => {
    if (isReading) {
        isStale = true;
        return;
    }
    isReading = true;
    try {
        do {
            isStale = false;
            const next = await readScene();
            const isNew = next !== null && next.turn !== scene.value?.turn;
            if (isNew) {
                picture.value = next.is === `recording` ? undefined : await readPicture();
            }
            scene.value = next;
            // A plain window's line (main.ts), which one that covers a monitor has no use for.
            document.documentElement.toggleAttribute(`data-card-edge`, !isClear && next?.is !== `screen`);
            if (next === null) {
                picture.value = undefined;
            }
            await nextTick();
            if (isNew) {
                await drawn(next.turn);
            }
        } while (isStale);
    } catch (error) {
        // Taken back while it was being read: the app says what there is instead.
        console.error(`[capture]`, error);
    } finally {
        isReading = false;
    }
};

const heard = (): void => void read();
onMounted(() => {
    window.addEventListener(CAPTURE_EVENT, heard);
    heard();
});
onUnmounted(() => window.removeEventListener(CAPTURE_EVENT, heard));
</script>

<template>
    <CaptureScreen v-if="scene?.is === `screen` && picture" :key="scene.turn" :scene="scene" :picture="picture" :is-clear="isClear" />
    <CaptureCard v-else-if="scene?.is === `card` && picture" :key="`card-${scene.turn}`" :scene="scene" :picture="picture" :is-clear="isClear" />
    <CapturePill v-else-if="scene?.is === `recording`" :key="`pill-${scene.turn}`" :scene="scene" :is-clear="isClear" />
</template>
