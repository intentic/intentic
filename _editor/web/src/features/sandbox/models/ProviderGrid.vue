<!-- Models' grid: every way in, always the same tiles in the same order, in rows filled evenly at any width
     (providerGrid.ts `tilesPerRow`): one row where the page is wide, two halves beside a docked chat, four across on a phone.
     Drawn by the page with what each tile holds, and with none of it by the outline that stands in while the page's code
     is on its way (ModelsOutline.vue). Columns follow the page's `@container`, not the window. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ModelSourceStanding } from "./modelSources";
import ProviderTile from "./ProviderTile.vue";
import { type TileKey, tilesPerRow, type TileTone } from "./providerGrid";

/** What one tile says, once the page knows. */
export interface TileShown {
    readonly line: { readonly text: string; readonly tone: TileTone } | undefined;
    readonly count: number | undefined;
    readonly standing: ModelSourceStanding | undefined;
    readonly known: boolean;
    readonly found: boolean;
    readonly keyFound: boolean;
}

const { tiles, facts = {} } = defineProps<{
    tiles: readonly TileKey[];
    selected: TileKey | undefined;
    facts?: Partial<Record<TileKey, TileShown>>;
    // The panel a tile opens, for assistive tech.
    controls: string;
}>();
const emit = defineEmits<{ select: [tile: TileKey] }>();
const t = useT();

// How many tiles a row has room for at each width the template names, with a name of nine letters on one line.
const columns = computed(() => ({
    "--tiles-phone": tilesPerRow(tiles.length, 4),
    "--tiles-pane": tilesPerRow(tiles.length, 6),
    "--tiles-page": tilesPerRow(tiles.length, 12),
}));
</script>

<template>
    <div
        role="group"
        :aria-label="t(`shared.models`)"
        class="grid grid-cols-[repeat(var(--tiles-phone),minmax(0,1fr))] gap-1 @sm:grid-cols-[repeat(var(--tiles-pane),minmax(0,1fr))] @3xl:grid-cols-[repeat(var(--tiles-page),minmax(0,1fr))]"
        :style="columns"
    >
        <ProviderTile
            v-for="tile in tiles"
            :key="tile"
            :tile="tile"
            :selected="selected === tile"
            :line="facts[tile]?.line"
            :count="facts[tile]?.count"
            :standing="facts[tile]?.standing"
            :known="facts[tile]?.known ?? false"
            :found="facts[tile]?.found ?? false"
            :key-found="facts[tile]?.keyFound ?? false"
            :controls="controls"
            @select="emit(`select`, tile)"
        />
    </div>
</template>
