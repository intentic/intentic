<!-- The way to the Nix profile before the overlay is read (NixMigrationOffer.vue, in the same frame): its fixed title and
     line drawn for real, the count of tools and its press as blocks. A sandbox with blocks added by hand, as the card's
     outline promises, is offered it until they have moved. Drawn by EnvironmentOverlayOutline.vue. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span class="skeleton block size-8 shrink-0 rounded-lg" aria-hidden="true" />
        <div class="flex min-w-0 grow basis-60 flex-col gap-1">
            <p class="text-sm font-medium text-content">{{ t(`sandbox.environmentCard.nixTitle`) }}</p>
            <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-subtle" aria-hidden="true">
                <li class="flex h-[1lh] items-center gap-x-1.5"><Icon name="bolt" /><span class="skeleton block h-2.5 w-56 max-w-full" /></li>
                <li class="inline-flex items-center gap-1.5"><Icon name="refresh" />{{ t(`sandbox.environmentCard.nixLive`) }}</li>
            </ul>
        </div>
        <span class="skeleton block h-7 w-28 rounded-md" aria-hidden="true" />
    </div>
</template>
