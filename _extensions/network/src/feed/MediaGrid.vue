<!-- A post's pictures and videos, laid out the way a feed reader expects: one at its own shape, two side by side, three
     with the first tall, four in a square. The space is held before anything loads (the source's own sizes when it gives
     them), pictures come straight from their hosts without a referrer, a video is its still with a play mark that opens
     the original, and media the author or source marked sensitive stays covered until asked. -->
<script setup lang="ts">
import { Icon, ImageView, Modal } from "@intentic/extension-ui";
import { computed, ref, shallowRef } from "vue";
import { t } from "../i18n.js";
import type { Media } from "../server/records.js";
import { pictureOf } from "./envelope";

const { media, sensitive = false, href } = defineProps<{
    media: readonly Media[];
    sensitive?: boolean;
    /** Where a video opens: the original post. */
    href?: string | undefined;
}>();

const covered = ref(sensitive);
const zoomed = shallowRef<Media | undefined>(undefined);
const zoomOpen = computed({ get: () => zoomed.value !== undefined, set: (open) => (zoomed.value = open ? zoomed.value : undefined) });

const shown = computed(() => media.slice(0, 4));
const stillOf = (item: Media): string | undefined => pictureOf(item.thumbnailUrl ?? item.contentUrl);
const fullOf = (item: Media): string | undefined => pictureOf(item.contentUrl) ?? pictureOf(item.thumbnailUrl);

// One picture keeps its own shape, held between a wide strip and a tall portrait so neither fills the screen.
const loneFrame = computed(() => {
    const [only] = shown.value;
    if (only?.width === undefined || only.height === undefined) {
        return { aspectRatio: `16 / 9` };
    }
    const ratio = Math.min(2.2, Math.max(0.75, only.width / only.height));
    return { aspectRatio: String(ratio) };
});
const GRID = [`grid-cols-1`, `grid-cols-1`, `grid-cols-2 grid-rows-1`, `grid-cols-2 grid-rows-2`, `grid-cols-2 grid-rows-2`] as const;
const grid = computed(() => GRID[shown.value.length] ?? GRID[1]);
// Three: the first stands tall on the left, the other two stack beside it.
const cellClass = (index: number): string => (shown.value.length === 3 && index === 0 ? `row-span-2` : ``);

const press = (item: Media): void => {
    if (covered.value) {
        covered.value = false;
        return;
    }
    if (item[`@type`] === `VideoObject`) {
        if (href !== undefined) {
            window.open(href, `_blank`, `noopener,noreferrer`);
        }
        return;
    }
    zoomed.value = item;
};
</script>

<template>
    <div class="relative mt-2 grid gap-0.5 overflow-hidden rounded-xl border border-line" :class="grid" :style="shown.length === 1 ? loneFrame : { aspectRatio: `16 / 9` }">
        <button
            v-for="(item, index) in shown"
            :key="item.contentUrl + index"
            type="button"
            class="group/cell relative h-full min-h-0 overflow-hidden bg-content/5"
            :class="cellClass(index)"
            :aria-label="item.caption ?? t(`card.image`, { index: index + 1 })"
            @click.stop="press(item)"
        >
            <img
                v-if="stillOf(item) !== undefined"
                :src="stillOf(item)"
                :alt="item.caption ?? ``"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                class="h-full w-full object-cover transition-transform duration-300 hover:scale-105"
                :class="covered ? `blur-2xl` : ``"
            />
            <span v-if="item[`@type`] === `VideoObject` && !covered" class="absolute inset-0 flex items-center justify-center" aria-hidden="true">
                <span class="flex size-12 items-center justify-center rounded-full bg-black/60 text-lg text-white shadow-md"><Icon name="play" /></span>
            </span>
            <span
                v-if="item.caption !== undefined && !covered"
                v-tooltip.top="{ title: t(`card.alt`), quote: item.caption }"
                class="absolute bottom-1.5 left-1.5 rounded-sm bg-black/70 px-1 text-3xs font-semibold leading-4 text-white"
                >{{ t(`card.alt`) }}</span
            >
        </button>
        <div v-if="covered" class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/30 text-white">
            <span class="flex items-center gap-1.5 text-xs font-medium"><Icon name="eye-slash" />{{ t(`card.sensitive`) }}</span>
            <span class="rounded-full bg-black/50 px-2.5 py-0.5 text-2xs">{{ t(`card.showMedia`) }}</span>
        </div>
    </div>
    <Modal v-model:open="zoomOpen" size="full" :header="zoomed?.caption ?? t(`card.image`, { index: 1 })">
        <ImageView v-if="zoomed !== undefined && fullOf(zoomed) !== undefined" :src="fullOf(zoomed)!" />
    </Modal>
</template>
