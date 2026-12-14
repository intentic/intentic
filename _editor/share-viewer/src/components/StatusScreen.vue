<script setup lang="ts">
import type { VNode } from "vue";
import Seal from "./Seal.vue";

// A whole-page moment: a link that does not open, a wall, something opening. The seal, one line in the display face,
// at most one plain line under it, and whatever the moment asks the reader to do. With no title it is the seal alone:
// the moment the share host is asked, or the manifest opens.

const { title = ``, line = ``, progress, muted = false } = defineProps<{ title?: string; line?: string; progress?: number; muted?: boolean }>();
defineSlots<{ default?: () => VNode[] }>();
</script>

<template>
    <section class="mx-auto flex min-h-full w-full max-w-sm flex-col items-center justify-center gap-5 px-6 py-10 text-center">
        <Seal :progress="progress" :muted="muted" />
        <div v-if="title || line" class="flex flex-col gap-2">
            <h1 class="font-display text-2xl leading-tight text-balance text-content">{{ title }}</h1>
            <p v-if="line" class="text-sm text-pretty text-muted">{{ line }}</p>
        </div>
        <div v-if="$slots[`default`]" class="flex w-full flex-col items-stretch gap-3 text-left">
            <slot />
        </div>
    </section>
</template>
