<script setup lang="ts">
import CatalogGrid from "./CatalogGrid.vue";

// A catalog still on its way, in the shape it will arrive in: <CatalogTile>s in <CatalogGrid>, the mark's band, a name
// and a line, so nothing moves when the real tiles land. For the first visit only: after that <Await>'s imprint draws the
// list as it last looked.

const {
    tiles = 6,
    control = false,
    roomy = false,
} = defineProps<{
    tiles?: number;
    /** The tiles will hold a switch at their end (an installed extension's), so the placeholder holds one too. */
    control?: boolean;
    /** The grid's own (CatalogGrid.vue). */
    roomy?: boolean;
}>();

// Names vary in length, so the bars do too, or the grid reads as a pattern rather than a list.
const NAME_WIDTHS = [`w-24`, `w-32`, `w-20`];
</script>

<template>
    <CatalogGrid :roomy="roomy" aria-hidden="true">
        <!-- A tile's own padding and two lines of its own type, so the grid neither grows nor shrinks when they replace it: as a
             height typed here it was 2px short a tile, and a list of nine landed 18px lower (2026-12-23). -->
        <div v-for="tile in tiles" :key="tile" class="flex items-stretch overflow-hidden rounded-lg bg-card shadow-sm">
            <span class="skeleton block w-11 shrink-0 rounded-none" />
            <div class="min-w-0 flex-1 px-2.5 py-2">
                <span class="flex h-[1lh] items-center text-xs"
                    ><span class="skeleton block h-2.5" :class="NAME_WIDTHS[tile % NAME_WIDTHS.length]"
                /></span>
                <span class="flex h-[1lh] items-center text-2xs"><span class="skeleton block h-2 w-3/5" /></span>
            </div>
            <span v-if="control" class="skeleton mr-3 ml-1 block h-4.5 w-8 shrink-0 self-center rounded-full" />
        </div>
    </CatalogGrid>
</template>
