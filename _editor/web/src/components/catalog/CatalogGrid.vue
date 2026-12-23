<!-- The grid a catalog's tiles (<CatalogTile>) sit in, one for every catalog (Capabilities, and Extensions' Browse and
     Installed), so they all wrap at the same widths, `roomy` ones a step later. How many columns fit is a fact about the pane, not the screen, so it
     asks its own container rather than the viewport. -->
<script setup lang="ts">
import { ListFill } from "@intentic/ui";

const { roomy = false } = defineProps<{
    /** For tiles told apart by their line rather than by a logo everybody knows: fewer to a row, so the line is read whole. */
    roomy?: boolean;
}>();

// The height (px) one tile adds to the page: 44 and its gap of 8, alone on a line on a phone and shared by a row elsewhere.
const pitch = globalThis.innerWidth < 640 ? 52 : roomy ? 26 : 17;
</script>

<template>
    <div class="@container">
        <div class="grid grid-cols-1 gap-2" :class="roomy ? `@2xl:grid-cols-2 @6xl:grid-cols-3` : `@xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4`">
            <ListFill :pitch="pitch"><slot /></ListFill>
        </div>
    </div>
</template>
