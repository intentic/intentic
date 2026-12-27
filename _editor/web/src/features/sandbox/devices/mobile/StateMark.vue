<!-- A computer, a phone or a sandbox as a phone's list draws it: its own mark with where it stands as a dot on the corner,
     green, amber or grey, as on the board's tiles. The dot carries no word: the row says one only when it is news. -->
<script setup lang="ts">
import { type StatusVariant, toneDot } from "@intentic/ui";

const { tone, pulsing = false } = defineProps<{
    tone: StatusVariant;
    /** On its way back: a dropped connection being dialled again. */
    pulsing?: boolean;
}>();
</script>

<template>
    <span class="relative shrink-0">
        <slot />
        <span
            :class="toneDot(tone, `absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card`, pulsing ? `motion-safe:animate-pulse` : ``)"
            aria-hidden="true"
        />
    </span>
</template>
