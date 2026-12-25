<!-- A tile's page before anything is known of it, as <CatalogDetail> lays it out: the way back, the tile's mark and name, then its connections. -->
<script setup lang="ts">
import { Button, RowGroup, SkeletonRows, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { paneScroll } from "../../phoneScreens";

const t = useT();
const { mobile } = useDevice();
</script>

<template>
    <div role="status" aria-busy="true" class="@container" :class="paneScroll(mobile)">
        <span class="sr-only">{{ t(`ui.status.loading`) }}</span>
        <div class="mx-auto flex max-w-xl flex-col @3xl:max-w-lg" aria-hidden="true">
            <span v-if="!mobile" :class="ui.textButton({ tone: `quiet` }, `mb-4 self-start`)">
                <Icon name="arrow-left" class="text-2xs" /> <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-16" /></span>
            </span>
            <div class="mb-4 flex items-center gap-3">
                <span class="skeleton block size-8 shrink-0" />
                <div class="min-w-0 flex-1">
                    <span v-if="!mobile" class="flex h-[1lh] items-center"><span class="skeleton block h-3.5 w-28" /></span>
                    <span class="flex h-[1lh] items-center text-xs"><span class="skeleton block h-2.5 w-52 max-w-full" /></span>
                </div>
            </div>
            <RowGroup :label="t(`shared.connections`)">
                <template #actions>
                    <Button :label="t(`ui.action.add`)" size="small" tier="boring" disabled
                        ><template #icon><Icon name="plus" /></template
                    ></Button>
                </template>
                <SkeletonRows :rows="1" />
            </RowGroup>
        </div>
    </div>
</template>
