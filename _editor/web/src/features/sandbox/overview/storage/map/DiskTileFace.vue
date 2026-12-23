<!-- What a tile of the disk map says of itself (DiskMap.vue): its glyph, its name and its size, by the room it has
     (diskTileText.ts). Drawn twice on a tile part of which can be freed, once on the tile and once clipped to that part in
     the ink that reads on the accent, so a word its edge runs through stays legible on both sides of it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import type { IconName } from "@intentic/ui/icons";
import type { TileText } from "./diskTileText";

const { text } = defineProps<{ glyph: IconName; label: string; bytes: string; text: TileText }>();

const FRAME = {
    tall: `flex-col items-start`,
    beside: `items-center gap-2 px-2`,
    stacked: `flex-col items-start px-2 py-1.5`,
    line: `items-center gap-1.5 px-2`,
    glyph: `items-center justify-center`,
    none: ``,
} as const satisfies Record<TileText["kind"], string>;

// The pack's 2-unit line is drawn for the rail's icons, and thickens with a larger one: here it keeps the weight it has
// there. A CSS property, so it outranks the svg's own attribute without a prop on Icon.
const RAIL_GLYPH = 1.1875;
const lineOf = (glyph: number): number => Math.min(2, (2 * RAIL_GLYPH) / glyph);
</script>

<template>
    <span
        class="absolute inset-x-0 flex"
        :class="[FRAME[text.kind], text.kind === `tall` ? (text.large ? `gap-2 p-2.5` : `gap-1.5 p-2`) : ``]"
        :style="{ top: `${text.shift}rem`, bottom: `${-text.shift}rem` }"
        aria-hidden="true"
    >
        <Icon v-if="text.glyph > 0" :name="glyph" class="shrink-0" :style="{ fontSize: `${text.glyph}rem`, strokeWidth: lineOf(text.glyph) }" />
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
