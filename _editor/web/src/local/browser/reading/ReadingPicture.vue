<!-- A PICTURE OF A DOCUMENT, had by the app from its site with no cookie once its place is near the screen: this window asks no
     site for anything. Its room is left before it comes, where its page says how large it is. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { Picture } from "./readingDoc";
import { useReading } from "./readingSeam";

const { picture, glyph } = defineProps<{
    picture: Picture;
    /** One as high as the line it stands in. */
    glyph?: boolean;
}>();

/** How far ahead of what is read. */
const NEAR = `800px`;
const reading = useReading();
const box = useTemplateRef<HTMLElement>(`box`);
const drawn = ref<string>();
const isGone = ref(false);
const room = computed(() =>
    glyph || picture.width === undefined || picture.height === undefined
        ? undefined
        : { aspectRatio: `${picture.width} / ${picture.height}`, width: `min(100%, ${picture.width}px)` },
);

let near: IntersectionObserver | undefined;
const bring = async (): Promise<void> => {
    drawn.value = await reading.picture(picture.url);
    isGone.value = drawn.value === undefined;
};
onMounted(() => {
    near = new IntersectionObserver(
        (seen) => {
            if (seen.some(({ isIntersecting }) => isIntersecting)) {
                near?.disconnect();
                void bring();
            }
        },
        // What scrolls, or the margin would be cut off at its edge.
        { root: box.value?.closest(`[data-reading]`) ?? null, rootMargin: NEAR },
    );
    if (box.value !== null) {
        near.observe(box.value);
    }
});
onBeforeUnmount(() => near?.disconnect());
</script>

<template>
    <span v-if="glyph" ref="box">
        <img v-if="drawn" :src="drawn" :alt="picture.alt" class="inline-block max-h-[2em] align-middle dark:rounded-sm dark:bg-white/90" @error="isGone = true" />
        <template v-else-if="isGone">{{ picture.alt }}</template>
    </span>
    <span v-else ref="box" class="mx-auto block max-w-full" :style="isGone ? undefined : room">
        <img v-if="drawn && !isGone" :src="drawn" :alt="picture.alt" class="mx-auto block h-auto max-w-full rounded-md" @error="isGone = true" />
        <span v-else-if="isGone && picture.alt" class="block text-sm text-muted">{{ picture.alt }}</span>
        <span v-else-if="room && !isGone" class="block size-full rounded-md bg-content/5"></span>
    </span>
</template>
