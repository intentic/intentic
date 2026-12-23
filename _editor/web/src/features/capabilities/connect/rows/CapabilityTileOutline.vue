<!-- A tile's page before anything is known of it: its heading and one row, where they will be. -->
<script setup lang="ts">
import { RowGroup, SkeletonRows } from "@intentic/ui";
</script>

<template>
    <div class="@container" aria-hidden="true">
        <div class="mx-auto flex max-w-xl flex-col @3xl:max-w-none @3xl:flex-row @3xl:justify-center @3xl:gap-6">
            <div class="flex min-w-0 flex-1 flex-col @3xl:max-w-lg">
                <span class="skeleton mb-4 block h-3 w-20" />
                <div class="mb-4 flex items-center gap-3">
                    <span class="skeleton block size-8 shrink-0" />
                    <div class="flex flex-1 flex-col gap-2">
                        <span class="skeleton block h-3 w-28" />
                        <span class="skeleton block h-2.5 w-56 max-w-full" />
                    </div>
                </div>
                <RowGroup>
                    <template #label><span class="skeleton inline-block h-2 w-24 align-middle" /></template>
                    <SkeletonRows :rows="1" description />
                </RowGroup>
            </div>
            <div class="hidden @3xl:block @3xl:w-80 @3xl:shrink-0 @4xl:w-96" />
        </div>
    </div>
</template>
