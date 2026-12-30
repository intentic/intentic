<script setup lang="ts">
import AppBrand from "@intentic/ui/src/components/brand/AppBrand.vue";
import ProgressRing from "@intentic/ui/src/components/charts/ProgressRing.vue";

// The page's one mark: the copy behind a link is sealed, and this is the seal. While something opens (a password's
// key being made, a file being decrypted) a ring traces around it with the real progress; a page that does not open
// shows it at rest, without colour.

const { progress, muted = false } = defineProps<{
    // 0 to 100 while something opens; omitted when nothing is.
    progress?: number;
    muted?: boolean;
}>();
</script>

<template>
    <div class="relative grid size-20 shrink-0 place-items-center" :class="muted ? `text-subtle` : `text-primary-500`">
        <ProgressRing v-if="progress !== undefined" :value="progress" :size="80" :stroke="2" class="absolute inset-0" />
        <span class="ui-picked grid size-16 place-items-center rounded-full text-3xl">
            <AppBrand shape="mark" :class="muted ? `!text-subtle` : `!text-lotus`" />
        </span>
    </div>
</template>
