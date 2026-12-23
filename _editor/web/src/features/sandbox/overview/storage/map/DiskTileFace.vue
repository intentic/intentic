<!-- What a tile of the disk map says of itself (DiskMap.vue): its glyph, its name and its size, by the room it has
     (diskTileText.ts). Drawn twice on a tile part of which can be freed, once on the tile and once in the liquid that part
     is drawn as, clipped to it and in the ink that reads on it, so a word the surface runs through stays legible on both
     sides of it. -->
<script setup lang="ts">
import type { StorageCategoryId } from "@intentic/sandbox-contract/schemas/metrics";
import type { DiskGroup } from "./diskMap";
import DiskGlyph from "./DiskGlyph.vue";
import type { TileText } from "./diskTileText";

const { text } = defineProps<{
    ids: readonly StorageCategoryId[];
    group: DiskGroup;
    label: string;
    bytes: string;
    text: TileText;
    on: `tile` | `liquid`;
}>();

const FRAME = {
    tall: `flex-col items-start`,
    beside: `items-center gap-2.5 px-2 py-1.5`,
    stacked: `flex-col items-start px-2 py-1.5`,
    line: `items-center gap-1.5 px-2`,
    glyph: `items-center justify-center`,
    none: ``,
} as const satisfies Record<TileText["kind"], string>;
</script>

<template>
    <span class="absolute inset-x-0 flex" :style="{ top: `${text.shift}rem`, bottom: `${-text.shift}rem` }" :class="[FRAME[text.kind], text.kind === `tall` ? (text.large ? `gap-2 p-2.5` : `gap-1.5 p-2`) : ``]" aria-hidden="true">
        <DiskGlyph v-if="text.glyph > 0" :ids="ids" :group="group" :on="on" :style="{ width: `${text.glyph}rem`, height: `${text.glyph}rem` }" />
        <span
            v-if="text.kind !== `glyph` && text.kind !== `none`"
            class="flex max-w-full min-w-0"
            :class="text.kind === `line` ? `items-baseline gap-1.5` : `flex-col`"
        >
            <span
                class="min-w-0 font-medium"
                :class="[text.large ? `text-sm leading-5` : `text-xs leading-4`, text.lines === 2 ? `line-clamp-2` : `truncate`]"
                >{{ label }}</span
            >
            <span class="shrink-0 leading-4 whitespace-nowrap tabular-nums opacity-80" :class="text.large ? `text-xs` : `text-2xs`">{{ bytes }}</span>
        </span>
    </span>
</template>
