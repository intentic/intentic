<!-- What the Connections page is about to list, before what is connected and the extensions' tiles are read: one tile's page where the address names a tile, else a list of tiles under their categories. -->
<script setup lang="ts">
import { SearchBar, Section, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import CatalogSkeleton from "../../../../components/catalog/CatalogSkeleton.vue";
import CapabilityTileOutline from "../rows/CapabilityTileOutline.vue";
import { paneScroll } from "../../phoneScreens";

const { tile, category } = defineProps<{
    /** The address names one tile. */
    tile: boolean;
    /** It names a slice of the catalog, whose filter reads what a tile does rather than where a connection goes. */
    category: boolean;
}>();

const t = useT();
const { mobile } = useDevice();

// A connection is a category's only one more often than not, so each stands under a heading of its own.
const LABEL_WIDTHS = [`w-20`, `w-24`, `w-28`, `w-16`];
</script>

<template>
    <CapabilityTileOutline v-if="tile" />

    <div v-else role="status" aria-busy="true" class="flex min-h-0 flex-1 flex-col gap-3">
        <span class="sr-only">{{ t(`ui.status.loading`) }}</span>
        <SearchBar
            v-if="category || !mobile"
            model-value=""
            variant="field"
            :placeholder="category ? t(`capabilities.capabilities.filterByNameWhat`) : t(`capabilities.capabilities.filterByNameHost`)"
            disabled
            aria-hidden="true"
        />
        <div class="flex flex-col gap-6" :class="paneScroll(mobile)" aria-hidden="true">
            <Section v-for="width in LABEL_WIDTHS" :key="width">
                <template #label
                    ><span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5" :class="width" /></span
                ></template>
                <CatalogSkeleton :tiles="1" />
            </Section>
        </div>
    </div>
</template>
