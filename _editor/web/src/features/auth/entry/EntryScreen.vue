<!-- A screen that stands before the editor: signing in, the desktop app's hand-off, a preview's pass, a sandbox's own way in
     (_editor/desktop-app). It wears the reader's own look and its picture, lit, as a new tab of Intentic Browser does
     (skins/wallpapers.css `.os-desktop`), with the brand and one column of words in the middle. -->
<script setup lang="ts">
import { AppBrand } from "@intentic/ui";

defineSlots<{
    default: () => unknown;
    /** What stands in the window's top left corner, level with its buttons: a way back. */
    corner?: () => unknown;
}>();
</script>

<template>
    <div class="entry os-desktop relative isolate flex min-h-dvh flex-col items-center bg-canvas px-4 py-8 text-content sm:px-6">
        <!-- Out of the flow, so it costs a short window none of its height. -->
        <div v-if="$slots[`corner`]" class="absolute left-2 top-1 flex h-(--bar-height) items-center"><slot name="corner" /></div>
        <main class="m-auto flex w-full max-w-md flex-col items-center text-center">
            <!-- The brand's own ember in every look, as on the site this reader most likely came from. -->
            <AppBrand class="mb-7 text-xl text-brand-500!" />
            <slot />
        </main>
    </div>
</template>

<style scoped>
/* The words' own ground: the look's canvas, deepest behind the column and gone before the picture's edges. */
.entry::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    background:
        radial-gradient(
            44rem 75% at 50% 46%,
            color-mix(in oklab, var(--color-canvas) 78%, transparent),
            color-mix(in oklab, var(--color-canvas) 58%, transparent) 45%,
            transparent 100%
        ),
        color-mix(in oklab, var(--color-canvas) 18%, transparent);
    pointer-events: none;
}

/* A window with no frame floats its buttons over the top right corner (workbench/window/WindowControls.vue), and the same
   band drags it. Inside the box, so it is not that much of overflow. */
html[data-frameless] .entry {
    padding-top: calc(var(--bar-height) + 1rem);
}
</style>
