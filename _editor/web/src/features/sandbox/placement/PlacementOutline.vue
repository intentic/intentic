<!-- Devices ▸ Placement before the machines are read, until it has been seen once: two computers' columns as the board draws them, each its mark, its name over its facts, its two meters named for real, and the sandboxes it runs. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";

const t = useT();

const COLUMNS = [
    { name: `w-24`, facts: `w-44`, sandboxes: [`w-20`, `w-24`] },
    { name: `w-28`, facts: `w-32`, sandboxes: [`w-24`] },
] as const;
</script>

<template>
    <div class="@container" aria-hidden="true">
        <div class="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4">
            <div v-for="column in COLUMNS" :key="column.name" class="flex min-w-0 flex-col gap-3 rounded-xl p-3">
                <div class="flex min-w-0 items-start gap-2.5">
                    <span class="skeleton block size-8 shrink-0 rounded-lg" />
                    <span class="flex min-w-0 flex-1 flex-col">
                        <span class="flex h-6 items-center"><span class="skeleton block h-3.5" :class="column.name" /></span>
                        <span class="flex h-[1lh] items-center text-xs"><span class="skeleton block h-2.5 max-w-full" :class="column.facts" /></span>
                    </span>
                </div>
                <div class="flex flex-col gap-2">
                    <div
                        v-for="meter in [t(`sandbox.placement.memoryLabel`), t(`sandbox.placement.diskLabel`)]"
                        :key="meter"
                        class="flex flex-col gap-1"
                    >
                        <span class="flex items-center justify-between gap-2 text-xs text-muted"
                            >{{ meter }}<span class="skeleton block h-2.5 w-24"
                        /></span>
                        <span class="skeleton block h-1.5 rounded-full" />
                    </div>
                </div>
                <div class="flex min-h-16 flex-col gap-2">
                    <div v-for="sandbox in column.sandboxes" :key="sandbox" class="ui-card flex min-w-0 flex-col gap-1 rounded-lg px-3 py-2.5">
                        <span class="flex items-center gap-2 text-sm">
                            <span class="skeleton block size-5 shrink-0 rounded-md" />
                            <span class="flex h-[1lh] items-center"><span class="skeleton block h-3" :class="sandbox" /></span>
                        </span>
                        <span class="flex h-[1lh] items-center text-xs"><span class="skeleton block h-2.5 w-40 max-w-full" /></span>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
