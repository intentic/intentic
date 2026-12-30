<!-- A wait with nothing to press: the brand's mark in the ring every wait for a sandbox has (gates/wait/SandboxWait.vue). -->
<script setup lang="ts">
import { AppBrand, ProgressRing } from "@intentic/ui";

const { done = false } = defineProps<{
    /** What was waited for is here: the ring closes and stands still. */
    readonly done?: boolean;
}>();
</script>

<template>
    <div class="flex flex-col items-center gap-4">
        <div class="relative grid size-20 place-items-center" aria-hidden="true">
            <ProgressRing
                :value="done ? 100 : 22"
                :size="80"
                :stroke="2.5"
                class="absolute inset-0 size-full text-content"
                :class="done ? `` : `motion-safe:animate-[spin_2.4s_linear_infinite]`"
            />
            <AppBrand shape="mark" class="text-3xl text-brand-500!" />
        </div>
        <div class="text-sm text-muted" role="status"><slot /></div>
    </div>
</template>
