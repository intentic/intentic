<!-- One kind of disk space as a small lit object (diskGlyphs.ts), in its group's hue; several are a tray of the first four,
     which is what a tile of small categories folded together is. The caller sizes it. `on` says what it lies on, since what
     stands out from the card does not from a tile of the glyph's own hue, nor from the liquid in one. -->
<script setup lang="ts">
import type { StorageCategoryId } from "@intentic/sandbox-contract/schemas/metrics";
import { computed, useId } from "vue";
import { DISK_GLYPHS, type GlyphPiece } from "./diskGlyphs";
import { type DiskGroup, groupHue } from "./diskMap";

const { ids, group, on = `card` } = defineProps<{
    ids: readonly StorageCategoryId[];
    group: DiskGroup;
    on?: `card` | `tile` | `liquid`;
}>();

const uid = useId();
const TONES = [`back`, `face`, `paper`, `deep`] as const;

// Where a tray stands its glyphs, two to a row.
const IN_TRAY = 0.4;
const SEATS = [`8 8`, `30.4 8`, `8 30.4`, `30.4 30.4`] as const;

const tray = computed(() => ids.length > 1);
const drawn = computed(() =>
    ids.slice(0, tray.value ? SEATS.length : 1).map((id, seat) => ({
        id,
        place: tray.value ? `translate(${SEATS[seat]}) scale(${IN_TRAY})` : undefined,
        pieces: DISK_GLYPHS[id].map((piece, index) => ({ piece, key: `${uid}-${seat}-${index}` })),
    })),
);
const turned = (piece: GlyphPiece): string | undefined => (piece.turn === undefined ? undefined : `rotate(${piece.turn.join(` `)})`);
</script>

<template>
    <svg class="disk-glyph shrink-0" :class="`on-${on}`" :style="groupHue(group)" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
            <linearGradient v-for="tone in TONES" :id="`${uid}-${tone}`" :key="tone" x1="0" y1="4" x2="0" y2="60" gradientUnits="userSpaceOnUse">
                <stop offset="0" :style="{ stopColor: `var(--glyph-${tone}-top)` }" />
                <stop offset="1" :style="{ stopColor: `var(--glyph-${tone}-foot)` }" />
            </linearGradient>
            <linearGradient :id="`${uid}-lip`" x1="0" y1="4" x2="0" y2="44" gradientUnits="userSpaceOnUse">
                <stop offset="0" stop-color="white" stop-opacity="0.95" />
                <stop offset="1" stop-color="white" stop-opacity="0.1" />
            </linearGradient>
        </defs>
        <rect v-if="tray" class="disk-glyph-tray" x="3" y="3" width="58" height="58" rx="15" />
        <g v-for="glyph in drawn" :key="glyph.id" :transform="glyph.place">
            <g v-for="{ piece, key } in glyph.pieces" :key="key" :transform="turned(piece)">
                <path
                    v-if="piece.line"
                    :d="piece.d"
                    fill="none"
                    :stroke="`url(#${uid}-${piece.tone})`"
                    :stroke-width="piece.line"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                />
                <template v-else>
                    <path :d="piece.d" :fill="`url(#${uid}-${piece.tone})`" />
                    <!-- The light round a piece's upper edges, kept inside it. A cut catches none. -->
                    <template v-if="piece.tone !== `deep`">
                        <clipPath :id="key"><path :d="piece.d" /></clipPath>
                        <path :d="piece.d" :class="`lip-${piece.tone}`" fill="none" :stroke="`url(#${uid}-lip)`" stroke-width="2.6" :clip-path="`url(#${key})`" />
                    </template>
                </template>
            </g>
        </g>
    </svg>
</template>

<style scoped>
/* Four tones of the group's hue, each a step from light at the top to deep at the foot. The light look's card and tiles
   are pale, so there the object is the dark thing on them; in the dark looks it is the lit one. */
.disk-glyph {
    overflow: visible;
    filter: drop-shadow(0 0.09rem 0.12rem rgb(var(--ui-shadow-tint) / 0.3));
    --glyph-paper-top: white;
    --glyph-paper-foot: color-mix(in oklab, var(--disk-hue) 22%, white);
    --glyph-face-top: color-mix(in oklab, var(--disk-hue) 92%, white);
    --glyph-face-foot: color-mix(in oklab, var(--disk-hue) 86%, black);
    --glyph-back-top: color-mix(in oklab, var(--disk-hue) 76%, black);
    --glyph-back-foot: color-mix(in oklab, var(--disk-hue) 60%, black);
    --glyph-deep-top: color-mix(in oklab, var(--disk-hue) 40%, black);
    --glyph-deep-foot: color-mix(in oklab, var(--disk-hue) 32%, black);
}

.on-card {
    --glyph-paper-top: color-mix(in oklab, var(--disk-hue) 24%, white);
    --glyph-paper-foot: color-mix(in oklab, var(--disk-hue) 44%, white);
}

:root[data-mode="dark"] .disk-glyph {
    --glyph-paper-top: white;
    --glyph-paper-foot: color-mix(in oklab, var(--disk-hue) 16%, white);
    --glyph-face-top: color-mix(in oklab, var(--disk-hue) 22%, white);
    --glyph-face-foot: color-mix(in oklab, var(--disk-hue) 72%, white);
    --glyph-back-top: color-mix(in oklab, var(--disk-hue) 78%, white);
    --glyph-back-foot: color-mix(in oklab, var(--disk-hue) 96%, black);
    --glyph-deep-top: color-mix(in oklab, var(--disk-hue) 50%, black);
    --glyph-deep-foot: color-mix(in oklab, var(--disk-hue) 40%, black);
}

/* Under the liquid everything is seen through it. */
.disk-glyph.on-liquid,
:root[data-mode="dark"] .disk-glyph.on-liquid {
    --glyph-paper-top: color-mix(in oklab, var(--color-primary-fill) 24%, white);
    --glyph-paper-foot: color-mix(in oklab, var(--color-primary-fill) 40%, white);
    --glyph-face-top: color-mix(in oklab, var(--color-primary-fill) 38%, white);
    --glyph-face-foot: color-mix(in oklab, var(--color-primary-fill) 66%, white);
    --glyph-back-top: color-mix(in oklab, var(--color-primary-fill) 80%, black);
    --glyph-back-foot: color-mix(in oklab, var(--color-primary-fill) 64%, black);
    --glyph-deep-top: color-mix(in oklab, var(--color-primary-fill) 42%, black);
    --glyph-deep-foot: color-mix(in oklab, var(--color-primary-fill) 32%, black);
}

.disk-glyph-tray {
    fill: var(--glyph-face-top);
    fill-opacity: 0.16;
    stroke: var(--glyph-face-top);
    stroke-opacity: 0.3;
    stroke-width: 1.2;
}

.lip-face {
    stroke-opacity: 0.8;
}

.lip-paper {
    stroke-opacity: 0.6;
}

.lip-back {
    stroke-opacity: 0.35;
}
</style>
