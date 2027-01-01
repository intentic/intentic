<!-- A program's mark as its own dock draws it: its brand's glyph in white (dark, for a brand too light for white) on its
     brand's colour, else the picture its installer gave, else its first letter on that colour. An app icon, not the
     catalog's tinted plate (BrandMark): what a person looks for in a dock is the icon the program wears on every computer. -->
<script setup lang="ts">
import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { basePx } from "@intentic/ui";
import { type Brand, brandUrl, loadBrand } from "@intentic/ui/brand-mark";
import { computed, ref, watch } from "vue";
import { markCorner } from "./iconGrid";
import { MARK_SHARE, markInk } from "./markInk";

const {
    mark,
    name,
    size,
    flush = false,
    inset = false,
    idle = false,
} = defineProps<{
    mark: AppMark;
    /** Its first letter is the mark when there is neither a glyph nor a picture. */
    name: string;
    /** Pixels at the default text size; under `flush`, only what is drawn inside scales with it. */
    size: number;
    /** A band along a catalog tile's edge (CatalogTile's #mark): the tile's height, square, no corners of its own. */
    flush?: boolean;
    /** A transparent desktop icon needs space around it on the tile, without the letter's colour. */
    inset?: boolean;
    /** Waiting for its install, or not offered here: the colour goes. */
    idle?: boolean;
}>();

// The brand's glyph, fetched once per slug for every mark in the app (brandMark.ts keeps them); undefined until it
// answers, or when the slug names nothing, and the letter stands in.
const glyph = ref<Brand>();
watch(
    () => (mark.image === undefined ? brandUrl(mark.slug) : undefined),
    (url) => {
        glyph.value = undefined;
        if (url !== undefined) {
            void loadBrand(url).then((brand) => {
                if (brandUrl(mark.slug) === url) {
                    glyph.value = brand;
                }
            });
        }
    },
    { immediate: true },
);

const letter = computed(() => name.trim().charAt(0).toLocaleUpperCase());
const ink = computed(() => markInk(mark));
</script>

<template>
    <span
        class="relative flex shrink-0 items-center justify-center overflow-hidden transition-[filter,opacity]"
        :class="[flush ? `` : `ring-1 ring-line-subtle ring-inset`, idle ? `opacity-45 grayscale` : ``]"
        :style="{
            backgroundColor: inset && mark.image !== undefined ? undefined : mark.color,
            ...(flush ? { width: `auto`, height: `100%`, aspectRatio: `1` } : { width: basePx(size), height: basePx(size), borderRadius: basePx(markCorner(size)) }),
        }"
        aria-hidden="true"
    >
        <img v-if="mark.image !== undefined" :src="mark.image" alt="" class="absolute inset-0 size-full" :class="inset ? `object-contain p-1.5` : `object-cover`" draggable="false" />
        <span
            v-else-if="glyph !== undefined"
            class="absolute"
            :style="{
                width: basePx(size * MARK_SHARE),
                height: basePx(size * MARK_SHARE),
                backgroundColor: ink,
                WebkitMaskImage: glyph.mask,
                WebkitMaskSize: `contain`,
                WebkitMaskPosition: `center`,
                WebkitMaskRepeat: `no-repeat`,
                maskImage: glyph.mask,
                maskSize: `contain`,
                maskPosition: `center`,
                maskRepeat: `no-repeat`,
            }"
        />
        <span v-else class="font-semibold leading-none" :style="{ color: ink, fontSize: basePx(size * 0.42) }">{{ letter }}</span>
    </span>
</template>
