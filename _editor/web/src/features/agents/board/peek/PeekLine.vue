<!-- One mark of the card in words: the glyph the card draws for it, what that stands for, and under it what more there is. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";

const { quote } = defineProps<{
    icon?: IconName | undefined;
    // The glyph's ink, the card's own for it.
    ink?: string | undefined;
    // What it stands for; absent where the card says that itself and only the rest is news.
    head?: string | undefined;
    // Said after it, quieter.
    also?: readonly (string | undefined)[] | undefined;
    // The words behind it, whole: a provider's message, a watch's note, the places a push went.
    quote?: string | undefined;
}>();
</script>

<template>
    <div class="flex items-start gap-1.5">
        <span class="flex h-lh w-3.5 shrink-0 items-center justify-center text-xs" :class="ink">
            <slot name="glyph"><Icon v-if="icon !== undefined" :name="icon" :class="icon === `circle-fill` ? `text-[0.45rem]` : ``" /></slot>
        </span>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <p v-if="head !== undefined" class="break-words">
                <span class="font-medium text-content">{{ head }}</span><template v-for="words in also ?? []" :key="words"><template v-if="words !== undefined"> · {{ words }}</template></template>
            </p>
            <!-- Clamped, since the chat holds the rest. -->
            <p v-if="quote !== undefined && quote !== ``" class="line-clamp-4 break-words whitespace-pre-line">{{ quote }}</p>
            <slot />
        </div>
    </div>
</template>
