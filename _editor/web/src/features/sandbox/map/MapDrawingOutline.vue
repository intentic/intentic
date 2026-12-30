<!-- The drawing before it has been seen once, compact as it opens: who gets in, the box, what it reaches, with their fixed
     headings, a few ways in, the box under the sandbox's own name with its secrets folded, and its outward blocks. Drawn by the map's own wait
     (SandboxMap.vue) and, under the map's bar, by the wait for its code (MapOutline.vue), so the two cannot differ. The
     stage lays itself out by its own measured width (MapStage.vue: across from 600px, roomy from 900px, rows in pairs
     when stacked from 520px); here the same breakpoints are container widths, so nothing is measured for a placeholder. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useSandbox } from "../../../client/sandbox/useSandbox";

const t = useT();
const { active } = useSandbox();
// Rows in pairs while stacked and wide enough, one column again once the three stand side by side (MapStage.vue `pairs`).
const PAIRS = `grid-cols-1 @[520px]:grid-cols-2 @[600px]:grid-cols-1`;
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="@container">
        <div
            class="grid grid-cols-1 gap-y-10 @[600px]:grid-cols-[minmax(8.5rem,12rem)_minmax(13rem,1fr)_minmax(10rem,14rem)] @[600px]:items-start @[600px]:gap-x-12 @[600px]:gap-y-3 @[900px]:grid-cols-[minmax(10rem,13.5rem)_minmax(15rem,1fr)_minmax(12rem,16.5rem)] @[900px]:gap-x-16"
            aria-hidden="true"
        >
            <h2 class="hidden px-1 text-xs font-medium text-muted @[600px]:block">{{ t(`sandbox.sandboxMap.whoGetsIn`) }}</h2>
            <span class="hidden @[600px]:block" />
            <h2 class="hidden px-1 text-xs font-medium text-muted @[600px]:block">{{ t(`sandbox.sandboxMap.whatItReaches`) }}</h2>

            <section class="flex min-w-0 flex-col gap-4">
                <h2 class="px-1 text-xs font-medium text-muted @[600px]:hidden">{{ t(`sandbox.sandboxMap.whoGetsIn`) }}</h2>
                <div v-for="(rows, cluster) in [3, 2, 1]" :key="cluster" class="flex flex-col gap-1.5">
                    <span class="flex h-[1lh] items-center px-1 text-2xs"><span class="skeleton block h-2 w-14" /></span>
                    <div class="grid gap-1" :class="PAIRS">
                        <span v-for="row in rows" :key="row" class="flex items-center gap-2 rounded-lg border border-line-subtle bg-card px-2 py-1">
                            <span class="skeleton block size-5 shrink-0 rounded-full" />
                            <span class="flex h-[1lh] min-w-0 flex-1 items-center text-sm"><span class="skeleton block h-3 w-3/5" /></span>
                        </span>
                    </div>
                </div>
            </section>

            <!-- MapBox.vue, compact. -->
            <div class="flex flex-col gap-3 rounded-2xl border border-line bg-card p-3">
                <header class="flex min-w-0 items-center gap-2.5">
                    <span class="flex size-6.5 shrink-0 items-center justify-center rounded-lg bg-primary-tint text-sm text-accent"><Icon name="box" /></span>
                    <span class="truncate text-sm font-semibold text-content">{{ active?.name ?? t(`sandbox.sandboxMap.theSandbox`) }}</span>
                </header>
                <section v-for="(chips, index) in [[`w-20`, `w-16`, `w-24`], [`w-24`, `w-16`, `w-20`]]" :key="index" class="flex flex-col gap-1.5">
                    <h3 class="text-2xs font-medium text-muted">{{ index === 0 ? t(`sandbox.sandboxMap.workspace`) : t(`sandbox.sandboxMap.roles`) }}</h3>
                    <div class="flex flex-wrap gap-1.5">
                        <span v-for="width in chips" :key="width" :class="ui.chip({ lead: true })">
                            <span class="skeleton block size-4 shrink-0 rounded-full" />
                            <span class="skeleton block h-2.5" :class="width" />
                        </span>
                    </div>
                </section>
                <!-- The secrets, folded to one chip as the compact box draws them. -->
                <div class="flex flex-wrap gap-1.5">
                    <!-- allow(recipes): the map draws its nodes by their edges, chips among them (MapNodeButton.vue) -->
                    <span class="ui-chip border-line-subtle"><Icon name="key" /><span>{{ t(`sandbox.sandboxMap.secrets`) }}</span><span class="skeleton block h-2.5 w-2.5" /></span>
                </div>
            </div>

            <section class="flex min-w-0 flex-col gap-3">
                <h2 class="px-1 text-xs font-medium text-muted @[600px]:hidden">{{ t(`sandbox.sandboxMap.whatItReaches`) }}</h2>
                <!-- MapGroupCard.vue, folded to a block. -->
                <div class="grid items-start gap-2" :class="PAIRS">
                    <span v-for="row in 6" :key="row" class="flex items-center gap-2.5 rounded-xl border border-line-subtle bg-card px-2.5 pb-2.5 pt-2">
                        <span class="skeleton block size-7 shrink-0 rounded-lg" />
                        <span class="flex min-w-0 flex-1 flex-col gap-1">
                            <span class="flex h-[1lh] items-center text-sm"><span class="skeleton block h-3 w-20" /></span>
                            <span class="flex gap-1.5"><span v-for="mark in 4" :key="mark" class="skeleton block size-3 rounded-sm" /></span>
                        </span>
                    </span>
                </div>
            </section>
        </div>
    </div>
</template>
