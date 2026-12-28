<!-- The sandbox's own picture or monogram: no plate, no border, so it reads quietly on whatever sits behind it. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { basePx } from "../../composables/useTextSize.js";
import Icon from "../primitives/Icon.vue";
import { logoStyleImage, readLogoStyle } from "./logoStyle.js";

const { size, image, name, plated } = defineProps<{
    /** Pixels; omit to stretch to the container's box (rail tile, list row). */
    size?: number;
    image?: string | null;
    name?: string;
    /** A plate under the initial or the glyph standing in for a picture, where nothing around it gives it one. */
    plated?: boolean;
}>();

// A logo made by the editor's Stylize logo (marked data-intentic-logo) is drawn from its marker in the current look,
// whatever look it was saved in, so the logos on one rail match and match the phone, which draws every one from its
// marker. One whose glyph has left the picker keeps its saved picture, minus the tinted square early ones painted
// behind the glyph, which read as the rail tile's own tint. Uploaded images pass untouched.
const STYLED_PREFIX = `data:image/svg+xml,`;
const STYLED_BACKING = /<rect width="64" height="64" rx="14" fill="#[0-9a-f]{6}" fill-opacity="\.14"\/>/i;
const src = computed(() => {
    if (!image?.startsWith(STYLED_PREFIX)) {
        return image;
    }
    const preset = readLogoStyle(image);
    if (preset !== undefined) {
        return logoStyleImage(preset);
    }
    let svg: string;
    try {
        svg = decodeURIComponent(image.slice(STYLED_PREFIX.length));
    } catch {
        return image;
    }
    return svg.includes(`data-intentic-logo=`) && STYLED_BACKING.test(svg)
        ? `${STYLED_PREFIX}${encodeURIComponent(svg.replace(STYLED_BACKING, ``))}`
        : image;
});

const letter = computed(() => {
    const initial = (name ?? ``).trim().charAt(0);
    return initial === `` ? undefined : initial.toUpperCase();
});

const box = computed(() =>
    size === undefined
        ? { width: `100%`, height: `100%`, fontSize: undefined as string | undefined }
        : {
              width: basePx(size),
              height: basePx(size),
              fontSize: basePx(Math.max(10, size * 0.45)),
          },
);
const broken = ref(false);
const drawn = computed(() => Boolean(src.value) && !broken.value);
watch(src, () => {
    broken.value = false;
});
</script>

<template>
    <span
        class="relative inline-flex shrink-0 items-center justify-center overflow-hidden text-muted"
        :class="plated && !drawn ? `bg-overlay` : ``"
        :style="{ width: box.width, height: box.height, ...(box.fontSize === undefined ? {} : { fontSize: box.fontSize }) }"
        aria-hidden="true"
    >
        <img v-if="src && drawn" :src="src" alt="" class="h-full w-full object-contain" draggable="false" @error="broken = true" />
        <span v-else-if="letter !== undefined" class="font-semibold uppercase leading-none text-content">{{ letter }}</span>
        <Icon v-else name="server" :style="{ fontSize: size === undefined ? `1.125rem` : basePx(size * 0.55) }" />
    </span>
</template>
