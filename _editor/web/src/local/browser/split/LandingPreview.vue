<!-- WHERE SOMETHING IS ABOUT TO STAND (split/BrowserStage.vue), shown before it is let go: the page parts there and the desktop
     is seen through it, with the thing's mark on that as large as a program's and its name under it. The picture is the one
     a new tab and a sandbox on its way have (skins/wallpapers.css `.os-desktop`), so what is let go comes up on what was
     already there.
     Until 2026-12-28 it was the look's accent mixed into its card: gold into slate is grey, and so was silver into glass, and
     half the screen of it with a small mark in the middle looked like nothing yet. -->
<script setup lang="ts">
import OpenMark from "../opener/OpenMark.vue";
import type { OpenFace } from "../opener/openThings";

const { face, low = false } = defineProps<{
    face: OpenFace;
    /** At the foot of its place, where something hangs over the middle. */
    low?: boolean;
}>();
</script>

<template>
    <div
        class="landing os-desktop flex flex-col items-center overflow-hidden rounded-xl border-2 border-primary-500 px-6"
        :class="low ? `justify-end pb-[6vh]` : `justify-center pb-[16vh]`"
    >
        <div class="landing-thing relative isolate flex max-w-full flex-col items-center gap-4">
            <OpenMark :face="face" large class="landing-mark" />
            <span class="landing-name max-w-full truncate text-xl font-medium text-content">{{ face.label }}</span>
        </div>
    </div>
</template>

<style scoped>
/* Its own ground where no wallpaper is worn; `.os-desktop` draws over it where one is. Clipped to the rim's inside, or a line
   of the picture shows round its corners. */
.landing {
    background: radial-gradient(130% 80% at 50% 0, color-mix(in oklab, var(--color-primary-500) 36%, var(--color-canvas)), var(--color-canvas))
        padding-box;
    box-shadow: 0 16px 40px -12px rgb(0 0 0 / 0.45);
    animation: landing-opens 260ms var(--ease-smooth);
}

/* PSEUDO-ELEMENT: the tone of the tray words stand on over a picture (skins/wallpapers.css), as wide as it takes for its edge
   not to be seen: the picture gives way to the name and keeps its colours. */
.landing-thing::before {
    content: "";
    position: absolute;
    z-index: -1;
    inset: -14rem -18rem;
    background: radial-gradient(
        closest-side,
        var(--wallpaper-tray, transparent) 15%,
        color-mix(in srgb, var(--wallpaper-tray, transparent) 45%, transparent) 55%,
        transparent
    );
}

/* Edged as well as dropped: a plate of the look's own by night is as dark as the sky it stands in. */
.landing-mark {
    box-shadow:
        inset 0 0 0 1px var(--color-line-strong),
        var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
    animation: landing-comes 320ms var(--ease-smooth);
}

.landing-name {
    text-shadow: var(--wallpaper-ink-shadow, none);
}

/* Opened by its clip and not by its scale: a picture pinned to the window is let go of by an element that is transformed, and
   would jump. */
@keyframes landing-opens {
    from {
        opacity: 0;
        clip-path: inset(9% 12% round 2rem);
    }
    to {
        clip-path: inset(-3.5rem round 0.75rem);
    }
}

@keyframes landing-comes {
    from {
        scale: 0.8;
    }
}

:root[data-motion="reduced"] :is(.landing, .landing-mark) {
    animation: none;
}
</style>
