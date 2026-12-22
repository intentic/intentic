<!-- Models' grid: every way in, always the same tiles in the same places; fluid columns, so a scrollbar never reflows it.
     Drawn by the page with what each tile holds, and with none of it by the outline that stands in while the page's code
     is on its way (ModelsOutline.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { ModelSourceStanding } from "./modelSources";
import ProviderTile from "./ProviderTile.vue";
import type { TileKey, TileTone } from "./providerGrid";

/** What one tile says, once the page knows. */
export interface TileShown {
    readonly line: { readonly text: string; readonly tone: TileTone } | undefined;
    readonly standing: ModelSourceStanding | undefined;
    readonly found: boolean;
    readonly keyFound: boolean;
}

const { facts = {} } = defineProps<{
    tiles: readonly TileKey[];
    selected: TileKey | undefined;
    facts?: Partial<Record<TileKey, TileShown>>;
    // The panel a tile opens, for assistive tech.
    controls: string;
}>();
const emit = defineEmits<{ select: [tile: TileKey] }>();
const t = useT();
</script>

<template>
    <div role="group" :aria-label="t(`shared.models`)" class="grid grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-1">
        <ProviderTile
            v-for="tile in tiles"
            :key="tile"
            :tile="tile"
            :selected="selected === tile"
            :line="facts[tile]?.line"
            :standing="facts[tile]?.standing"
            :found="facts[tile]?.found ?? false"
            :key-found="facts[tile]?.keyFound ?? false"
            :controls="controls"
            @select="emit(`select`, tile)"
        />
    </div>
</template>
