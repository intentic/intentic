<script setup lang="ts">
import { useBlobUrls } from "../blobUrl";

// Video and audio, decrypted whole and played from memory with the browser's own controls; `playsinline` keeps an
// iPhone from taking a video fullscreen before the reader asks.
const { bytes, type, name, kind } = defineProps<{ bytes: Uint8Array; type: string; name: string; kind: `video` | `audio` }>();
const blobUrl = useBlobUrls();
const src = blobUrl(bytes, type);
</script>

<template>
    <div v-if="kind === `video`" class="absolute inset-0 grid place-items-center bg-black">
        <video :src="src" controls playsinline preload="metadata" class="max-h-full max-w-full" :aria-label="name" />
    </div>
    <div v-else class="mx-auto flex min-h-full w-full max-w-md flex-col items-center justify-center gap-4 px-6 py-10">
        <Icon name="waveform" class="text-4xl text-subtle" />
        <p class="max-w-full truncate text-sm text-content">{{ name }}</p>
        <audio :src="src" controls preload="metadata" class="w-full" :aria-label="name" />
    </div>
</template>
