<!-- THE ONE LIFTED SHAPE OF A STRIP: what is in front, on a ground of its own with the strip all round it. Whoever draws the
     strip says where it stands (`at`, in the strip's pixels); it slides there from where it was, and goes along with the tabs
     where those are on their way too (stripMotion.ts). With no place said it fills what
     it is in, which is a mark of the strip's own (local/browser/strip/DesktopMark.vue). A strip has one at most: that, or its
     tabs' (LiveTabStrip.vue).
     IT JOINS NOTHING UNDER IT (2026-12-30): until then it ran into the bar with the address by two concave feet, which stood on
     nothing wherever that bar is folded away (local/browser/fold/useFold.ts). To take the page's colour instead was turned
     down: a page of the strip's own colour has no tab then, and of two side by side each has another. -->
<script setup lang="ts">
defineProps<{
    at?: { readonly left: number; readonly width: number } | undefined;
    // One tab by itself, which is in use: on the plate. Of a few side by side only one is, and has the plate to itself.
    alone?: boolean;
    // Slide to a new place by itself; not on the first one, nor under a pointer that carries it or with tabs that move.
    glide?: boolean;
}>();
</script>

<template>
    <div
        class="strip-lift pointer-events-none absolute inset-y-1 left-px rounded-lg bg-card"
        :class="[glide ? 'strip-lift-glide' : '', at === undefined ? 'right-px' : '']"
        :data-alone="alone ? `` : undefined"
        :style="at === undefined ? undefined : { transform: `translateX(${at.left}px)`, width: `${at.width - 2}px` }"
        aria-hidden="true"
    />
</template>

<style scoped>
/* PSEUDO-ELEMENT: the plate every pick in the app stands on (utilities.css), over the shape's own ground so that it can come and
   go as the shape slides. Laid twice, since once is too faint on a tab. */
.strip-lift::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--ui-plate), var(--ui-plate);
    box-shadow: var(--ui-plate-shadow);
    opacity: 0;
    transition: opacity 160ms ease;
}

.strip-lift[data-alone]::before {
    opacity: 1;
}

.strip-lift-glide {
    transition:
        transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1),
        width 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

:root[data-motion="reduced"] .strip-lift-glide,
:root[data-motion="reduced"] .strip-lift::before {
    transition: none;
}
</style>
