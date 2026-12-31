<!-- Installed extensions as tiles, the same grid whichever group they are in (Needs you, Added by you, Built in, a search's answer). -->
<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import CatalogGrid from "../../../../components/catalog/CatalogGrid.vue";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import ExtensionTile from "../ExtensionTile.vue";
import { extensionBusy } from "../extensionWork";

defineProps<{
    entries: readonly ExtensionEntry[];
    /** Whether this reader may change them; below maintainer the tiles hold nothing to press but themselves. */
    manage: boolean;
}>();
const emit = defineEmits<{ toggle: [entry: ExtensionEntry, enabled: boolean]; startAgain: [entry: ExtensionEntry]; open: [entry: ExtensionEntry] }>();
</script>

<template>
    <CatalogGrid roomy>
        <!-- What stands before them in the same grid (the cards of ExtensionsOwed.vue). -->
        <slot />
        <ExtensionTile
            v-for="entry in entries"
            :key="entry.extension.id"
            :data-extension="entry.extension.id"
            :entry="entry"
            :pending="extensionBusy(entry.extension.id, extensionIdOf(entry.extension.manifest))"
            :manage="manage"
            @toggle="(enabled) => emit(`toggle`, entry, enabled)"
            @start-again="emit(`startAgain`, entry)"
            @open="emit(`open`, entry)"
        />
    </CatalogGrid>
</template>
