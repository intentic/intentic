<script setup lang="ts">
import type { StorageScan } from "@intentic/sandbox-contract/schemas/metrics";
import type { Tip } from "@intentic/ui";
import { formatBytes, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { NEAR_LIMIT } from "../../../../models/sandbox/liveMetrics";
import {
    DISK_GROUPS,
    type DiskGroup,
    type DiskSegment,
    type DiskTile,
    diskSegments,
    GROUP_SWATCH,
    groupBytes,
    mapTiles,
    squarify,
} from "./diskMap";
import { diskGroupLabel, storageCategoryLabel } from "./storageCategories";
import { shareOfCounted } from "./storageView";

// The disk drawn to scale (2026-11-24). The bar is the whole volume: what the sandbox holds, by what the reader can do
// about it, then what the volume reports used that the sandbox does not hold, hatched, on a track of the free space.
// Under it a treemap of the sandbox's own share, every tile as big as what it holds, so the largest things are the
// first things seen; a press on one opens its page (StoragePage.vue). Categories under three hundredths of the sandbox
// share one tile (diskMap.ts mapTiles), which opens the list of them. The faint wedge that once joined the bar's
// sandbox stretch to the map (until 2026-12-16) sat under the figures line, apart from the stretch it widened from,
// and read as a rendering glitch; the shared colours already tie the two together.

const t = useT();
const { scan } = defineProps<{ scan: StorageScan }>();
const emit = defineEmits<{ open: [tile: DiskTile] }>();

const hatchId = useId();
const clipId = useId();

const segments = computed(() => diskSegments(scan));
const disk = computed(() => {
    const volume = scan.disk;
    if (volume === undefined || volume.totalBytes <= 0) {
        return undefined;
    }
    return { ...volume, freeBytes: Math.max(0, volume.totalBytes - volume.usedBytes), near: volume.usedBytes / volume.totalBytes >= NEAR_LIMIT };
});

// The group colours as fills and as tiles, from the one table the legend's swatches read (GROUP_SWATCH).
const FILL = { free: `fill-primary-fill`, yours: `fill-content/25`, own: `fill-content/12` } as const satisfies Record<DiskGroup, string>;
const TILE = {
    free: `${GROUP_SWATCH.free} text-fill-content`,
    yours: `${GROUP_SWATCH.yours} text-content`,
    own: `${GROUP_SWATCH.own} text-content`,
} as const satisfies Record<DiskGroup, string>;

const segmentTip = (segment: DiskSegment): Tip => ({
    title: diskGroupLabel(segment.key),
    rows: [{ label: t(`sandbox.diskMap.size`), value: formatBytes(segment.bytes) }],
    note: segment.key === `outside` ? t(`sandbox.diskMap.outsideNote`) : undefined,
});

const legend = computed(() => [
    ...DISK_GROUPS.map((group) => ({ key: group, bytes: groupBytes(scan.categories, group) })),
    { key: `outside` as const, bytes: segments.value?.find((segment) => segment.key === `outside`)?.bytes ?? 0 },
].filter((entry) => entry.bytes > 0));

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
// How a tile says what it is, by the room it has: its name over its size, the name wrapping onto a second line where
// the tile is tall enough; the two on one line where it is wide but short; its size alone; nothing, the hover still
// saying both. In rems, so they follow the interface scale; heights count the tile's own padding. A size is drawn
// only where its measured width fits inside the padding: a fixed guess at it cut "3.8 GB" short on a narrow tile.
const STACKED = { width: 4, height: 3 };
const TWO_LINES = 4;
const INLINE = { height: 1.75, label: 2.5 };
const SIZED = { height: 1.75 };
// The tile's side padding (px-2.5; px-2 on a tile with its size alone, which keeps a figure on a narrower tile) and the
// inline gap between name and size (gap-1.5).
const PAD = 0.625;
const SIZE_PAD = 0.5;
const INLINE_GAP = 0.375;
type TileText = `stacked` | `inline` | `size` | `none`;

// Text's drawn width, measured on a hidden copy of the line it goes in: the size line, and the name line, whose longest
// word decides whether a name may wrap (a word wider than the tile cannot, and line-clamp cuts it with no ellipsis).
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
const longestWord = (label: string): number => Math.max(0, ...label.split(/\s+/).map((word) => textWidth(nameProbe.value, word)));

const tileText = ({ w, h }: { readonly w: number; readonly h: number }, sizeWidth: number): TileText => {
    const px = rem.value;
    const inner = w - 2 * GAP - 2 * PAD * px;
    if (inner >= sizeWidth && w >= STACKED.width * px && h >= STACKED.height * px) {
        return `stacked`;
    }
    if (h < SIZED.height * px) {
        return `none`;
    }
    if (inner >= sizeWidth + (INLINE_GAP + INLINE.label) * px && h >= INLINE.height * px) {
        return `inline`;
    }
    return w - 2 * GAP - 2 * SIZE_PAD * px >= sizeWidth ? `size` : `none`;
};

const tileLabel = (tile: DiskTile): string =>
    tile.kind === `category` ? storageCategoryLabel(tile.id) : t(`sandbox.diskMap.smaller`, { count: tile.ids.length }, tile.ids.length);

const tiles = computed(() =>
    squarify(mapTiles(scan.categories), size.value.width, size.value.height).map((tile) => ({
        tile,
        key: tile.kind === `category` ? tile.id : `smaller`,
        label: tileLabel(tile),
        look: tile.kind === `category` ? TILE[tile.group] : TILE.own,
        bytes: formatBytes(tile.bytes),
        text: tileText(tile, textWidth(sizeProbe.value, formatBytes(tile.bytes))),
        wraps: tile.h >= TWO_LINES * rem.value && longestWord(tileLabel(tile)) <= tile.w - 2 * GAP - 2 * PAD * rem.value,
        style: {
            left: `${tile.x + GAP}px`,
            top: `${tile.y + GAP}px`,
            width: `${Math.max(0, tile.w - 2 * GAP)}px`,
            height: `${Math.max(0, tile.h - 2 * GAP)}px`,
        },
        tip: {
            title: tileLabel(tile),
            rows: [
                { label: t(`sandbox.diskMap.size`), value: formatBytes(tile.bytes) },
                { label: t(`sandbox.diskMap.ofSandbox`), value: formatPercent(shareOfCounted(tile.bytes, scan)) },
            ],
        } satisfies Tip,
    })),
);
</script>

<template>
    <div class="flex flex-col">
        <template v-if="disk && segments">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 text-xs tabular-nums">
                <p :class="disk.near ? `text-warning` : `text-content`">
                    {{ t(`sandbox.sandboxStorageCard.diskUsed`, { used: formatBytes(disk.usedBytes), total: formatBytes(disk.totalBytes) }) }}
                </p>
                <p class="text-muted">{{ t(`sandbox.sandboxStorageCard.diskFree`, { bytes: formatBytes(disk.freeBytes) }) }}</p>
            </div>
            <svg
                class="mt-2 h-2 w-full"
                role="img"
                :aria-label="t(`sandbox.sandboxStorageCard.diskUsed`, { used: formatBytes(disk.usedBytes), total: formatBytes(disk.totalBytes) })"
            >
                <defs>
                    <pattern :id="hatchId" patternUnits="userSpaceOnUse" width="4" height="4" patternTransform="rotate(45)">
                        <rect width="1.5" height="4" class="fill-content/35" />
                    </pattern>
                    <clipPath :id="clipId"><rect width="100%" height="100%" rx="4" /></clipPath>
                </defs>
                <g :clip-path="`url(#${clipId})`">
                    <rect width="100%" height="100%" class="fill-content/6" />
                    <rect
                        v-for="segment in segments"
                        :key="segment.key"
                        :x="`${segment.start * 100}%`"
                        :width="`${segment.size * 100}%`"
                        height="100%"
                        :class="segment.key === `outside` ? `` : FILL[segment.key]"
                        :fill="segment.key === `outside` ? `url(#${hatchId})` : undefined"
                        v-tooltip.top="segmentTip(segment)"
                    />
                </g>
            </svg>
        </template>

        <div ref="box" class="relative h-48" :class="disk && segments ? `mt-4` : ``" role="group" :aria-label="t(`sandbox.diskMap.label`)">
            <button
                v-for="entry in tiles"
                :key="entry.key"
                type="button"
                class="absolute flex cursor-pointer overflow-hidden rounded-md text-left outline-none hover:ring-2 hover:ring-content/25 hover:ring-inset focus-visible:ring-2 focus-visible:ring-primary-500/60"
                :class="[
                    entry.look,
                    entry.text === `inline` ? `flex-row items-center gap-1.5 px-2.5` : `flex-col items-start gap-0.5 py-2`,
                    entry.text === `size` || entry.text === `none` ? `px-2` : entry.text === `stacked` ? `px-2.5` : ``,
                ]"
                :style="entry.style"
                :data-disk-tile="entry.key"
                :aria-label="`${entry.label}, ${formatBytes(entry.tile.bytes)}`"
                v-tooltip.top="entry.tip"
                @click="emit(`open`, entry.tile)"
            >
                <span
                    v-if="entry.text === `stacked` || entry.text === `inline`"
                    class="min-w-0 text-xs leading-4 font-medium"
                    :class="entry.text === `inline` ? `truncate` : entry.wraps ? `line-clamp-2 w-full shrink-0` : `w-full shrink-0 truncate`"
                    aria-hidden="true"
                    >{{ entry.label }}</span
                >
                <span v-if="entry.text !== `none`" class="shrink-0 whitespace-nowrap text-2xs tabular-nums opacity-80" aria-hidden="true">{{
                    entry.bytes
                }}</span>
            </button>
            <span ref="sizeProbe" class="invisible absolute top-0 left-0 whitespace-nowrap text-2xs tabular-nums" aria-hidden="true" />
            <span ref="nameProbe" class="invisible absolute top-0 left-0 whitespace-nowrap text-xs font-medium" aria-hidden="true" />
        </div>

        <ul class="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-2xs text-muted">
            <li v-for="entry in legend" :key="entry.key" class="flex items-center gap-1.5 tabular-nums">
                <svg v-if="entry.key === `outside`" class="size-2.5 shrink-0 rounded-xs" aria-hidden="true">
                    <rect width="100%" height="100%" class="fill-content/6" />
                    <rect width="100%" height="100%" :fill="`url(#${hatchId})`" />
                </svg>
                <span v-else class="size-2.5 shrink-0 rounded-xs" :class="GROUP_SWATCH[entry.key]" aria-hidden="true" />
                <span>{{ diskGroupLabel(entry.key) }}</span>
                <span class="text-subtle">{{ formatBytes(entry.bytes) }}</span>
            </li>
        </ul>
    </div>
</template>
