<script setup lang="ts">
import ImageView from "@intentic/ui/src/components/primitives/ImageView.vue";
import { useBlobUrls } from "../blobUrl";

// A shared picture in the kit's own image surface: fitted to the screen, pinch or wheel to zoom about the point,
// drag to pan.
const { bytes, type } = defineProps<{ bytes: Uint8Array; type: string }>();
const blobUrl = useBlobUrls();
const src = blobUrl(bytes, type);
</script>

<template>
    <div class="absolute inset-0">
        <ImageView :src="src" />
    </div>
</template>
