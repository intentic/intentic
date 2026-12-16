<!-- The environment card before the overlay is read: the card an applied environment draws, its header with the view
     switch, badge and refresh as blocks (they read the overlay), over the way to Nix and the contents' own outline. Drawn by the card's wait
     (SandboxEnvironment.vue) and by the page's outline (EnvironmentOutline.vue). -->
<script setup lang="ts">
import { RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import EnvironmentContentsOutline from "./EnvironmentContentsOutline.vue";
import NixMigrationOfferOutline from "./NixMigrationOfferOutline.vue";

const t = useT();
</script>

<template>
    <RowGroup :label="t(`sandbox.words.environment`)">
        <template #actions>
            <span class="flex items-center justify-end gap-2" aria-hidden="true">
                <span class="skeleton block h-6 w-32 rounded-md" />
                <span class="skeleton block h-5 w-20 rounded-full" />
                <span class="skeleton block size-5" />
            </span>
        </template>
        <RowNote variant="block"><NixMigrationOfferOutline /></RowNote>
        <RowNote variant="block">
            <EnvironmentContentsOutline />
        </RowNote>
    </RowGroup>
</template>
