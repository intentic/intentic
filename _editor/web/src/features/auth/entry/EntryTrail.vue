<!-- Who is opening what, or where a sign-in went, as a picture: one end, the state between them as a glyph, the other end. -->
<script setup lang="ts">
import { type IconName, ui } from "@intentic/ui";

const { glyph, live = false } = defineProps<{
    /** What stands between the two: a lock, a key, the way out of this window. */
    glyph: IconName;
    /** It is being waited for now. */
    live?: boolean;
}>();
</script>

<template>
    <div class="flex items-center justify-center" aria-hidden="true">
        <template v-if="$slots[`from`]">
            <slot name="from" />
            <span class="w-5 border-t-2 border-dotted border-line-strong"></span>
        </template>
        <span :class="ui.disc({ size: `lg`, plate: true }, live && `motion-safe:animate-pulse`)"><Icon :name="glyph" /></span>
        <span class="w-5 border-t-2 border-dotted border-line-strong"></span>
        <slot name="to" />
    </div>
</template>
