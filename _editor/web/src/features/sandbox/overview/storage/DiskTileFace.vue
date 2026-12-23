<!-- What a tile of the disk map says of itself (DiskMap.vue): its glyph, its name and its size, by the room it has
     (diskTileText.ts). Drawn twice on a tile part of which can be freed, once on the tile and once clipped to that part in
     the ink that reads on the accent, so a word the edge runs through stays legible on both sides of it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import type { IconName } from "@intentic/ui/icons";
import type { TileText } from "./diskTileText";

const { text } = defineProps<{ glyph: IconName; label: string; bytes: string; text: TileText }>();

const FRAME = {
    tall: `flex-col items-start gap-1.5 py-2 pr-1 pl-2`,
    stacked: `flex-col items-start py-1.5 pr-1 pl-2`,
    line: `items-center gap-1.5 pr-1 pl-2`,
    glyph: `items-center justify-center`,
    none: ``,
} as const satisfies Record<TileText["kind"], string>;
</script>

<template>
    <span class="absolute inset-0 flex" :class="FRAME[text.kind]" aria-hidden="true">
        <Icon v-if="text.glyph && text.kind !== `stacked`" :name="glyph" class="shrink-0 text-sm" />
        <span
            v-if="text.kind !== `glyph` && text.kind !== `none`"
            class="flex max-w-full min-w-0"
            :class="text.kind === `line` ? `items-baseline gap-1.5` : `flex-col`"
        >
            <span class="flex min-w-0 items-center gap-1.5">
                <Icon v-if="text.glyph && text.kind === `stacked`" :name="glyph" class="shrink-0 text-sm" />
                <span class="min-w-0 text-xs leading-4 font-medium" :class="text.lines === 2 ? `line-clamp-2` : `truncate`">{{ label }}</span>
            </span>
            <span class="shrink-0 text-2xs leading-4 whitespace-nowrap tabular-nums opacity-80">{{ bytes }}</span>
        </span>
    </span>
</template>
