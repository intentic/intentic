<!-- The single icon primitive for the app: draws the native SVG paths in icons/iconSets.ts. -->
<script setup lang="ts">
import { computed, useAttrs } from "vue";
import { ICONS, type IconName } from "../../icons/iconSets.js";
import type { Glyph } from "../../icons/glyph.js";

const { name, spin = false } = defineProps<{ name: IconName; spin?: boolean }>();

// Attrs aren't reactive; read them during rendering so a changed accessible name is respected.
const attrs = useAttrs();
const label = (): string | undefined => {
    for (const key of [`aria-label`, `ariaLabel`, `title`]) {
        const value = attrs[key];
        if (typeof value === `string` && value.length > 0) {
            return value;
        }
    }
    return undefined;
};
const drawing = computed<Glyph>(() => ICONS[name]);

/* The spinner is drawn against the pack's own rules, because it is the only glyph that moves and moving geometry has different needs from still geometry. */
const isSpinner = computed(() => name === `spinner`);
const SPINNER_STROKE = 2.5;

// Silent unless named: most icons sit beside text that already says the same thing.
const silent = (): true | undefined => (label() !== undefined || attrs[`aria-labelledby`] ? undefined : true);

// The pack's ink, set on the <svg> itself and inherited, so a still glyph is the svg and its paths: no group of its own,
// on the most numerous element in the app.
const INK = {
    xmlns: `http://www.w3.org/2000/svg`,
    viewBox: `0 0 24 24`,
    width: `1em`,
    height: `1em`,
    focusable: `false`,
    fill: `none`,
    stroke: `currentColor`,
    "stroke-width": `2`,
    "stroke-linecap": `square`,
    "stroke-linejoin": `miter`,
    "stroke-miterlimit": `2`,
} as const;
</script>

<template>
    <!-- TURNING, the glyph sits in an HTML box and the box turns. Chromium composites a transform on an SVG element only at
         an effective zoom of 1, and a display scaled to 125% or 150% (zoom-for-DSF) is never at 1, so a turning <svg> was
         re-styled, re-painted and re-layerized on the main thread at the screen's refresh rate, over the whole page: one
         spinner on a 240 Hz laptop at 125% held a core ~25% busy and fed Blink's heap ~13 MB/s of garbage, which is
         most of what made the desktop app's renderer pass a gigabyte (2026-11-21). An HTML box turns on the compositor
         at any zoom. -->
    <span v-if="spin" class="ui-icon ui-icon-turning" role="img" :aria-hidden="silent()" :aria-label="label()">
        <svg v-bind="INK" aria-hidden="true" :shape-rendering="isSpinner ? `geometricPrecision` : undefined">
            <circle v-if="isSpinner" cx="12" cy="12" r="8.75" :stroke-width="SPINNER_STROKE" opacity="0.35" />
            <!-- The spinner's heavier, round-ended stroke goes on its arc itself. -->
            <path
                v-if="drawing.outline"
                :d="drawing.outline"
                :stroke-width="isSpinner ? SPINNER_STROKE : undefined"
                :stroke-linecap="isSpinner ? `round` : undefined"
            />
            <path v-if="drawing.solid" :d="drawing.solid" fill="currentColor" stroke="none" />
        </svg>
    </span>
    <svg
        v-else
        v-bind="INK"
        role="img"
        :aria-hidden="silent()"
        :aria-label="label()"
        class="ui-icon"
        :shape-rendering="isSpinner ? `geometricPrecision` : undefined"
    >
        <!-- The circle the spinner's arc travels, at a quiet fraction of the same ink. -->
        <circle v-if="isSpinner" cx="12" cy="12" r="8.75" :stroke-width="SPINNER_STROKE" opacity="0.35" />
        <path
            v-if="drawing.outline"
            :d="drawing.outline"
            :stroke-width="isSpinner ? SPINNER_STROKE : undefined"
            :stroke-linecap="isSpinner ? `round` : undefined"
        />
        <path v-if="drawing.solid" :d="drawing.solid" fill="currentColor" stroke="none" />
    </svg>
</template>

<style scoped>
/* THE SPINNER ON THE COMPOSITOR: the whole glyph turns as one composited layer, rasterised once and rotated off the main
   thread. Its track is a full circle about the centre, so turning it with the arc changes nothing the eye can see. The
   box that turns is the HTML span around the glyph, never the <svg> (the template says why); its size is in
   utilities.css, beside `.ui-icon`, so a utility on the <Icon> still outranks it.
   Never SMIL, which re-styles, re-lays-out and re-paints the page every frame on the main thread: nine such spinners held
   it 56% busy on the /agents board at 4x CPU throttle, and 3% turned this way. A developer's build kept SMIL until
   2026-12-27, to spare an open DevTools Styles editor; in Chromium 156 a spinner refreshes that editor exactly as often
   drawn either way, since what refreshes it is a change to any node its tree has loaded, an animation or not.
   Reduced motion slows it to 3s rather than stopping it: a still mark beside live work reads as hung. */
.ui-icon-turning {
    animation: ui-icon-turn 1.1s linear infinite;
}

@keyframes ui-icon-turn {
    to {
        transform: rotate(1turn);
    }
}

:root[data-motion="reduced"] .ui-icon-turning {
    animation-duration: 3s;
}
</style>
