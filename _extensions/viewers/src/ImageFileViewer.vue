<script setup lang="ts">
import { ImageView } from "@intentic/extension-ui";
import { onBeforeUnmount, ref, watch } from "vue";
import CannotShowPicture from "./picture/CannotShowPicture.vue";

/* Image preview: the kit's ImageView (zoom, pan, transparency checkerboard) pointed at the bytes the host fetched. A
   picture this webview can't decode (an AVIF on an older WebKitGTK, damaged bytes) says so over a Download button
   rather than leaving the pane empty. */

const { blob } = defineProps<{ blob: Blob }>();
const emit = defineEmits<{ download: [] }>();

const url = ref<string>();
const failed = ref(false);

const revoke = (): void => {
    if (url.value !== undefined) {
        URL.revokeObjectURL(url.value);
    }
};

watch(
    () => blob,
    (next) => {
        revoke();
        failed.value = false;
        url.value = URL.createObjectURL(next);
    },
    { immediate: true },
);
onBeforeUnmount(revoke);
</script>

<template>
    <CannotShowPicture v-if="failed" @download="emit(`download`)" />
    <ImageView v-else-if="url" :src="url" @error="failed = true" />
</template>
