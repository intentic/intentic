<script setup lang="ts">
import type { StorageScan } from "@intentic/sandbox-contract/schemas/metrics";
import type { Tip } from "@intentic/ui";
import { formatBytes, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { fluidBand } from "./diskFluid";
import DiskFluid from "./DiskFluid.vue";
import { type DiskSegment, type DiskTile, diskSegments, groupBytes, groupsBySize, groupSwatch, groupTile, layRegions, mapRegions } from "./diskMap";
import DiskTileFace from "./DiskTileFace.vue";
import { tileText } from "./diskTileText";
import { diskGroupLabel, storageCategoryLabel } from "../storageCategories";
import { diskSpace, shareOfCounted } from "../storageView";

// The disk drawn to scale (2026-11-24, redrawn 2026-12-23). What is left leads, since that is the question a disk card is
// opened with. The bar is the whole volume: what the sandbox holds in its three colours, then everything else on the disk
// in grey, then the free space as empty track. Under it a treemap of the sandbox's own share, each kind of space one
// region (diskMap.ts layRegions), every tile as big as what it holds; a press on one opens its page (StoragePage.vue).
//
// Colour says what kind of space it is, and only the accent at full strength says what can go: the part of a tile that
// cleaning would give back now stands in it as a liquid (DiskFluid.vue), as high as its share of the tile. Until
// 2026-12-23 a whole category wore the accent as "can be cleaned", so the map promised 87 GB over a clean-up row that
// offered 13.

const t = useT();
const { scan } = defineProps<{ scan: StorageScan }>();
const emit = defineEmits<{ open: [tile: DiskTile] }>();

const segments = computed(() => diskSegments(scan));
const disk = computed(() => diskSpace(scan));
const counted = computed(() => scan.categories.reduce((total, category) => total + category.bytes, 0));
const outside = computed(() => segments.value?.find((segment) => segment.key === `outside`)?.bytes ?? 0);

// Everything outside the sandbox is one neutral grey: it is context for the coloured part, not something to act on here.
const OUTSIDE = `bg-content/25`;
const segmentTip = (segment: DiskSegment): Tip => ({
    title: diskGroupLabel(segment.key),
    rows: [{ label: t(`sandbox.diskMap.size`), value: formatBytes(segment.bytes) }],
    note: segment.key === `outside` ? t(`sandbox.diskMap.outsideNote`) : undefined,
});

const legend = computed(() => groupsBySize(scan.categories).map((group) => ({ key: group, bytes: groupBytes(scan.categories, group) })));

// The map's own box, measured, since a treemap is laid in pixels: a phone's column and a side panel opening both
// change it, and a width read once would leave the tiles where the old one put them.
const box = ref<HTMLElement>();
const size = ref({ width: 0, height: 0 });
// The root's font size, which the reader's interface scale sets: every room a tile's text needs is in rems, read
// against it. The box's own height is in rems too, so a change of scale reaches the observer below.
const rem = ref(16);
let observer: ResizeObserver | undefined;
onMounted(() => {
    if (box.value === undefined) {
        return;
    }
    observer = new ResizeObserver(([entry]) => {
        if (entry !== undefined) {
            rem.value = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
            widths.clear();
            size.value = { width: entry.contentRect.width, height: entry.contentRect.height };
        }
    });
    observer.observe(box.value);
});
onBeforeUnmount(() => observer?.disconnect());

// Each tile in from its neighbours, so two of one colour still read as two: a 3px seam, wide enough that the rounded
// corners of two tiles do not pinch it into notches.
const GAP = 1.5;
// Text's drawn width, measured on a hidden copy of the line it goes in: the size line, and the name line, whose words
// decide whether a name may wrap (a word wider than the tile cannot, and line-clamp cuts it with no ellipsis).
const sizeProbe = ref<HTMLElement>();
const nameProbe = ref<HTMLElement>();
const widths = new Map<string, number>();
const textWidth = (probe: HTMLElement | undefined, text: string): number => {
    const key = `${probe === nameProbe.value ? `name` : `size`}:${text}`;
    const cached = widths.get(key);
    if (cached !== undefined) {
        return cached;
    }
    if (probe === undefined) {
        return Number.POSITIVE_INFINITY;
    }
    probe.textContent = text;
    const width = Math.ceil(probe.getBoundingClientRect().width);
    widths.set(key, width);
    return width;
};

const tileLabel = (tile: DiskTile): string =>
    tile.kind === `category` ? storageCategoryLabel(tile.id) : t(`sandbox.diskMap.smaller`, { count: tile.ids.length }, tile.ids.length);

const tiles = computed(() =>
    layRegions(mapRegions(scan.categories), size.value.width, size.value.height).map((tile, index) => {
        const label = tileLabel(tile);
        const bytes = formatBytes(tile.bytes);
        const width = Math.max(0, tile.w - 2 * GAP);
        const height = Math.max(0, tile.h - 2 * GAP);
        const holds = tile.freeable > 0 && width > 0 && height > 0;
        const share = tile.freeable / tile.bytes;
        const band = fluidBand({ height, share, rem: rem.value });
        const text = tileText({
            width: width / rem.value,
            height: height / rem.value,
            name: textWidth(nameProbe.value, label) / rem.value,
            words: label.split(/\s+/).map((word) => textWidth(nameProbe.value, word) / rem.value),
            size: textWidth(sizeProbe.value, bytes) / rem.value,
            surface: holds ? { from: band.from / rem.value, to: band.to / rem.value } : undefined,
        });
        return {
            tile,
            key: tile.kind === `category` ? tile.id : `smaller-${tile.group}`,
            face: {
                label,
                bytes,
                ids: tile.kind === `category` ? [tile.id] : tile.ids,
                group: tile.group,
                text,
            },
            // The part of the tile that can go now. Each starts at its own place along the swell (the golden ratio's
            // step), so neighbours do not wave in step.
            fluid: holds ? { width, height, share, rem: rem.value, phase: (index * 0.618) % 1, words: text.reach * rem.value } : undefined,
            style: { ...groupTile(tile.group), left: `${tile.x + GAP}px`, top: `${tile.y + GAP}px`, width: `${width}px`, height: `${height}px` },
            tip: {
                title: label,
                rows: [
                    { label: t(`sandbox.diskMap.size`), value: bytes },
                    { label: t(`sandbox.diskMap.ofSandbox`), value: formatPercent(shareOfCounted(tile.bytes, scan)) },
                    ...(tile.freeable > 0 ? [{ label: t(`sandbox.diskMap.freeable`), value: t(`sandbox.diskReclaim.upTo`, { bytes: formatBytes(tile.freeable) }) }] : []),
                ],
            } satisfies Tip,
        };
    }),
);
</script>

<template>
    <div class="flex flex-col">
        <template v-if="disk && segments">
            <p class="flex items-baseline gap-1.5 tabular-nums">
                <span class="text-lg" :class="disk.near ? `text-warning` : `text-content`">{{
                    t(`sandbox.sandboxStorageCard.diskFree`, { bytes: formatBytes(disk.freeBytes) })
                }}</span>
                <span class="text-xs text-muted">{{ t(`sandbox.diskMap.ofTotal`, { total: formatBytes(disk.totalBytes) }) }}</span>
            </p>
            <div
                class="disk-bar relative mt-2 flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full"
                role="img"
                :aria-label="t(`sandbox.sandboxStorageCard.diskUsed`, { used: formatBytes(disk.usedBytes), total: formatBytes(disk.totalBytes) })"
            >
                <span
                    v-for="segment in segments"
                    :key="segment.key"
                    class="h-full min-w-0.5"
                    :class="segment.key === `outside` ? OUTSIDE : ``"
                    :style="[{ width: `${segment.size * 100}%` }, segment.key === `outside` ? {} : groupSwatch(segment.key)]"
                    v-tooltip.top="segmentTip(segment)"
                />
                <span class="h-full flex-1 bg-content/8" />
            </div>
            <div class="mt-2 flex flex-wrap justify-between gap-x-5 gap-y-1 text-xs text-muted tabular-nums">
                <span class="flex items-center gap-1.5">
                    <!-- The bar's coloured stretch in small: the three colours together are the sandbox. -->
                    <span class="flex size-2.5 shrink-0 overflow-hidden rounded-xs" aria-hidden="true">
                        <span v-for="entry in legend" :key="entry.key" class="flex-1" :style="groupSwatch(entry.key)" />
                    </span>
                    {{ t(`sandbox.diskMap.sandbox`) }}
                    <span class="text-content">{{ formatBytes(counted) }}</span>
                </span>
                <span v-if="outside > 0" class="flex items-center gap-1.5">
                    <span class="size-2.5 shrink-0 rounded-xs" :class="OUTSIDE" aria-hidden="true" />
                    {{ diskGroupLabel(`outside`) }}
                    <span class="text-content">{{ formatBytes(outside) }}</span>
                </span>
            </div>
        </template>

        <div ref="box" class="relative h-52" :class="disk && segments ? `mt-3` : ``" role="group" :aria-label="t(`sandbox.diskMap.label`)">
            <button
                v-for="entry in tiles"
                :key="entry.key"
                type="button"
                class="disk-tile absolute cursor-pointer overflow-hidden rounded-md text-left text-content outline-none"
                :style="entry.style"
                :data-disk-tile="entry.key"
                :aria-label="`${entry.face.label}, ${entry.face.bytes}`"
                v-tooltip.top="entry.tip"
                @click="emit(`open`, entry.tile)"
            >
                <DiskTileFace v-bind="entry.face" on="tile" />
                <DiskFluid v-if="entry.fluid" v-bind="entry.fluid"><DiskTileFace v-bind="entry.face" on="liquid" /></DiskFluid>
            </button>
            <span ref="sizeProbe" class="invisible absolute top-0 left-0 whitespace-nowrap text-2xs tabular-nums" aria-hidden="true" />
            <span ref="nameProbe" class="invisible absolute top-0 left-0 whitespace-nowrap text-xs font-medium" aria-hidden="true" />
        </div>

        <ul class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-muted">
            <li v-for="entry in legend" :key="entry.key" class="flex items-center gap-1.5 tabular-nums">
                <span class="size-2.5 shrink-0 rounded-xs" :style="groupSwatch(entry.key)" aria-hidden="true" />
                {{ diskGroupLabel(entry.key) }}
                <span class="text-content">{{ formatBytes(entry.bytes) }}</span>
            </li>
        </ul>
    </div>
</template>

<style scoped>
/* The bar lit from above like the tiles under it. */
.disk-bar::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: linear-gradient(to bottom, rgb(255 255 255 / 0.22), transparent 45%, rgb(0 0 0 / 0.1));
    pointer-events: none;
}

/* A lip of light along the top edge and round the rest a breath of it, over whatever the tile holds: a liquid full to the
   brim lies under the rim. The ring says which tile the pointer or the focus is on. */
.disk-tile::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 0.2),
        inset 0 0 0 1px rgb(255 255 255 / 0.06);
    transition: box-shadow var(--motion-hover);
    pointer-events: none;
}

.disk-tile:hover::after {
    box-shadow: inset 0 0 0 1.5px rgb(255 255 255 / 0.5);
}

.disk-tile:focus-visible::after {
    box-shadow: inset 0 0 0 2px var(--color-primary-500);
}

/* The glyph lifts toward the pointer, both its drawings together. */
.disk-tile :deep(.disk-glyph) {
    transition: transform var(--motion-base) var(--ease-smooth);
}

.disk-tile:hover :deep(.disk-glyph) {
    transform: translateY(-0.125rem) scale(1.05);
}
</style>
