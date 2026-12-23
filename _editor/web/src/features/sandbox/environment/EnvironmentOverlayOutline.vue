<!-- The environment card before the overlay is read: the card an applied environment draws, its header with the badge and
     refresh as blocks (they read the overlay), and on Advanced the view switch before them, over the contents' own outline.
     Drawn by the card's wait (SandboxEnvironment.vue) and by the page's outline (EnvironmentOutline.vue). Until
     2026-12-23 it also drew the offer to move to Nix, which most sandboxes are never made. -->
<script setup lang="ts">
import { RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import EnvironmentContentsOutline from "./EnvironmentContentsOutline.vue";
import { storedDetail } from "../../../parts/sandbox/detailLevel";

const t = useT();
const { level } = storedDetail(`page:environment`);
</script>

<template>
    <RowGroup :label="t(`sandbox.words.environment`)">
        <template #actions>
            <span class="flex min-h-6 items-center justify-end gap-2" aria-hidden="true">
                <span v-if="level === `advanced`" class="skeleton block h-6 w-32 rounded-md" />
                <span class="skeleton block h-5 w-20 rounded-full" />
                <span class="skeleton block size-5" />
            </span>
        </template>
        <RowNote variant="block">
            <EnvironmentContentsOutline />
        </RowNote>
    </RowGroup>
</template>
