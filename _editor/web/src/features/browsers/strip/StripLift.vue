<!-- THE ONE LIFTED SHAPE OF A STRIP: what is in front, risen out of the strip and run into the page under it by two concave
     feet. Whoever draws the strip says where it stands (`left`, `width`, in the strip's pixels); it slides there from where
     it was. A strip has one at most: its tabs' (LiveTabStrip.vue), or this computer's (local/browser/strip/ThisComputer.vue). -->
<script setup lang="ts">
defineProps<{
    left: number;
    width: number;
    // Slide to a new place; not on the first one, nor under a pointer that carries it.
    glide?: boolean;
}>();
</script>

<template>
    <div
        class="strip-lift pointer-events-none absolute bottom-0 left-0 h-8"
        :class="glide ? 'strip-lift-glide' : ''"
        :style="{ transform: `translateX(${left}px)`, width: `${width}px` }"
        aria-hidden="true"
    />
</template>

<style scoped>
/* PSEUDO-ELEMENTS: the two feet, each a square of the shape's colour with a quarter circle taken out of it. */
.strip-lift {
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    background: var(--color-card);
}

.strip-lift-glide {
    transition:
        transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1),
        width 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.strip-lift::before,
.strip-lift::after {
    content: "";
    position: absolute;
    bottom: 0;
    width: var(--radius-lg);
    height: var(--radius-lg);
}

.strip-lift::before {
    left: calc(-1 * var(--radius-lg));
    background: radial-gradient(circle at 0 0, transparent calc(var(--radius-lg) - 0.5px), var(--color-card) var(--radius-lg));
}

.strip-lift::after {
    right: calc(-1 * var(--radius-lg));
    background: radial-gradient(circle at 100% 0, transparent calc(var(--radius-lg) - 0.5px), var(--color-card) var(--radius-lg));
}

:root[data-motion="reduced"] .strip-lift-glide {
    transition: none;
}
</style>
