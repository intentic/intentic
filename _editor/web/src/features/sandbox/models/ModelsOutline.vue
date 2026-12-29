<!-- Models before its code has come: the grid under its real header, every tile drawn for real (they are the same tiles
     in the same places in every sandbox, ProviderGrid.vue) with nothing yet said on them, and under it the open tile's
     panel, its accounts as rows under a heading bar (ProviderPanel.vue), since the page always arrives with a tile open.
     Drawn by the wait for the page's code (SandboxHub.vue) until the page has been seen once. Inert: a press here would
     open a panel the page has not drawn. -->
<script setup lang="ts">
import { Button, Icon, RowGroup, Section, SkeletonRows, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useRoute } from "vue-router";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useTier } from "../../../client/sandbox/useTier";
import ProviderGrid from "./ProviderGrid.vue";
import ProvidersExplainer from "./ProvidersExplainer.vue";
import { MODEL_TILES, shownTiles } from "./providerGrid";

const t = useT();
const route = useRoute();
const { canShip } = useTier();
const { can } = useAccess();
// The same tiles and the same open one the page draws (SandboxModels.vue): the address names it.
const tiles = computed(() => shownTiles(canShip.value || can(`capabilities.add`)));
const opened = computed(() => MODEL_TILES.find((tile) => tile === route.query[`open`]));
const panelId = useId();
// A phone's rows are two lines, a wide page's one (ConnectionRow.vue).
const { mobile } = useDevice();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container flex flex-col gap-6">
        <Section :label="t(`shared.allProviders`)" inert>
            <template #info>
                <ProvidersExplainer :label="t(`sandbox.dataProtection.about`, { name: t(`shared.allProviders`) })" :can-ship="canShip" />
            </template>
            <template v-if="canShip" #actions>
                <Button tier="boring" size="small" :label="t(`connect.connect.foundKeysLook`)">
                    <template #icon><Icon name="search" /></template>
                </Button>
            </template>
            <ProviderGrid :tiles :selected="opened" :controls="panelId" />
        </Section>
        <RowGroup :id="panelId" aria-hidden="true">
            <template #label><span class="skeleton block h-2.5 w-20" /></template>
            <!-- Add account and Add API key, which nearly every provider has. -->
            <template #actions>
                <span class="skeleton block h-7 w-28 rounded-lg" />
                <span class="skeleton block h-7 w-28 rounded-lg" />
            </template>
            <SkeletonRows :rows="3" :description="mobile" meta />
        </RowGroup>
    </div>
</template>
