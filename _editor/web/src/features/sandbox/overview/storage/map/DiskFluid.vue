<!-- The part of a tile that can go now, as a liquid standing in it (diskFluid.ts has its shape). It rises into the tile as
     the map arrives and then lies still; it flows only while the pointer or the focus is on its tile, since a loop left
     running keeps the browser drawing for as long as the page is open (@intentic/ui motion/rest.ts).

     The slot is the tile's face again, in the ink that reads on the liquid. It is clipped to the liquid by the same box
     that moves the swell, and moved back by as much as that box moves, so the words hold still while the surface passes
     over them, and all of it is transforms, which the compositor plays alone. -->
<script setup lang="ts">
import { computed } from "vue";
import { fluidBubbles, type FluidRoom, fluidShape } from "./diskFluid";

const room = defineProps<FluidRoom>();

// How fast the swell passes, in rems a second: a slow roll.
const PACE = 1.7;

const shape = computed(() => fluidShape(room));
const bubbles = computed(() => fluidBubbles(room));
const wide = computed(() => Math.ceil(room.width + shape.value.period));
const vars = computed(() => ({
    "--fluid-width": `${room.width}px`,
    "--fluid-wide": `${wide.value}px`,
    "--fluid-period": `${shape.value.period}px`,
    "--fluid-time": `${shape.value.period / room.rem / PACE}s`,
    "--fluid-level": `${shape.value.level}px`,
    "--fluid-depth": `${room.height - shape.value.level}px`,
}));
</script>

<template>
    <span class="fluid text-fill-content" :style="vars" data-disk-freeable>
        <span class="fluid-swell" :style="{ clipPath: `path('${shape.outline}')` }">
            <span class="fluid-body" :style="{ clipPath: `path('${shape.body}')` }" />
            <svg class="fluid-edge" :width="wide" :height="room.height" aria-hidden="true">
                <path class="fluid-lip" :d="shape.surface" />
            </svg>
            <span class="fluid-still">
                <span class="fluid-light" />
                <span
                    v-for="(bubble, index) in bubbles"
                    :key="index"
                    class="fluid-bubble"
                    :style="{
                        left: `${bubble.left}px`,
                        width: `${bubble.size}px`,
                        height: `${bubble.size}px`,
                        animationDuration: `${bubble.rise}s`,
                        animationDelay: `${-bubble.into}s`,
                    }"
                />
                <slot />
            </span>
        </span>
    </span>
</template>

<style scoped>
.fluid {
    position: absolute;
    inset: 0;
    --fluid-play: paused;
    /* The accent as a liquid in a glass: its surface catches the light, a dark band lies just under the near edge where
       the glass bends it, and the body clears toward the foot, where light comes through. Chroma stops short of what the
       light look's orange would clip at, which would turn it red; an accent already near white (silver's) darkens by
       more, so it reads as metal rather than snow. The light look's words on it are white, so there it glows less, and
       its band is the milder. */
    --fluid-dark: max(0, l - 0.75) * 0.9;
    --fluid-plane: oklch(from var(--color-primary-fill) calc(l + 0.13) min(c * 0.95, 0.15) calc(h + 6));
    --fluid-rim: oklch(from var(--color-primary-fill) calc(l - 0.09) min(c * 1.1, 0.16) calc(h - 4));
    --fluid-mid: oklch(from var(--color-primary-fill) calc(l - 0.04 - var(--fluid-dark) * 0.5) min(c * 1.35, 0.16) calc(h - 4));
    --fluid-glow: oklch(from var(--color-primary-fill) calc(l + 0.02) min(c * 1.35, 0.16) calc(h + 4));
}

:root[data-mode="dark"] .fluid {
    --fluid-rim: oklch(from var(--color-primary-fill) calc(l - 0.13 - var(--fluid-dark)) min(c * 1.35, 0.16) calc(h - 9));
    --fluid-glow: oklch(from var(--color-primary-fill) calc(l + 0.1) min(c * 1.35, 0.16) calc(h + 4));
}

.fluid-swell,
.fluid-body,
.fluid-edge,
.fluid-still,
.fluid-light {
    position: absolute;
    top: 0;
    left: 0;
    height: 100%;
}

.fluid-swell {
    width: var(--fluid-wide);
    background: var(--fluid-plane);
    animation:
        fluid-drift var(--fluid-time) linear infinite var(--fluid-play),
        fluid-rise 1.4s var(--ease-smooth) backwards;
}

.fluid-still {
    width: var(--fluid-width);
    animation:
        fluid-drift-back var(--fluid-time) linear infinite var(--fluid-play),
        fluid-rise-back 1.4s var(--ease-smooth) backwards;
}

.fluid-body {
    width: 100%;
    background: linear-gradient(
        to bottom,
        var(--fluid-rim) var(--fluid-level),
        var(--fluid-mid) calc(var(--fluid-level) + min(1.1rem, var(--fluid-depth) * 0.4)),
        var(--color-primary-fill)
    );
}

.fluid-edge {
    overflow: visible;
    fill: none;
}

.fluid-lip {
    stroke: white;
    stroke-opacity: 0.9;
    stroke-width: 1.5px;
}

/* What comes through it from the foot, and the glass's own shade down either side. */
.fluid-light {
    width: 100%;
    background:
        radial-gradient(75% min(9rem, var(--fluid-depth)) at 50% 100%, color-mix(in oklab, var(--fluid-glow) 85%, transparent), transparent 75%),
        linear-gradient(to right, rgb(0 0 0 / 0.13), transparent 10%, transparent 90%, rgb(0 0 0 / 0.13));
}

.fluid-bubble {
    position: absolute;
    bottom: 0;
    border-radius: 9999px;
    background: radial-gradient(circle at 34% 30%, rgb(255 255 255 / 0.95) 0 14%, rgb(255 255 255 / 0.1) 30% 60%, rgb(255 255 255 / 0.5) 100%);
    animation-name: fluid-bubble;
    animation-timing-function: linear;
    animation-iteration-count: infinite;
    animation-play-state: var(--fluid-play);
}

[data-disk-tile]:hover .fluid,
[data-disk-tile]:focus-visible .fluid {
    --fluid-play: running;
}

:root[data-motion="reduced"] .fluid {
    --fluid-play: paused;
}

:root[data-motion="reduced"] .fluid-swell,
:root[data-motion="reduced"] .fluid-still {
    animation: none;
}

@keyframes fluid-drift {
    to {
        transform: translateX(calc(-1 * var(--fluid-period)));
    }
}

@keyframes fluid-drift-back {
    to {
        transform: translateX(var(--fluid-period));
    }
}

@keyframes fluid-rise {
    from {
        translate: calc(-0.5 * var(--fluid-period)) calc(var(--fluid-depth) + 0.5rem);
    }
}

@keyframes fluid-rise-back {
    from {
        translate: calc(0.5 * var(--fluid-period)) calc(-1 * var(--fluid-depth) - 0.5rem);
    }
}

@keyframes fluid-bubble {
    0% {
        transform: translateY(0);
        opacity: 0;
    }
    12%,
    88% {
        opacity: 1;
    }
    100% {
        transform: translateY(calc(-1 * var(--fluid-depth) + 0.5rem));
        opacity: 0;
    }
}
</style>
