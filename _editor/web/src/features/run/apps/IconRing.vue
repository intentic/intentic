<!-- The ring round an app's icon while something of it is on its way: a line that keeps the icon's own corners, the same
     distance off it all the way round. What is counted fills it clockwise from the middle of the top edge; what nothing
     counts is a quarter of it going round. The arc travels along the line rather than the line turning, since only a circle
     can turn in place. It fills the icon's box (iconGrid.ts). -->
<script setup lang="ts">
import { ICON_BOX, ICON_SIZE, markCorner } from "./iconGrid";

const { ring } = defineProps<{
    /** How far it has come, 0 to 100, or `turning` where nothing counts it. */
    ring: number | `turning`;
}>();

const STROKE = 2;
// The line runs down the middle of its stroke, and its corners share their centres with the icon's.
const EDGE = STROKE / 2;
const FAR = ICON_BOX - EDGE;
const R = markCorner(ICON_SIZE) + (ICON_BOX - ICON_SIZE) / 2 - EDGE;
const arcTo = (x: number, y: number): string => `A${R} ${R} 0 0 1 ${x} ${y}`;
const LINE = [
    `M${ICON_BOX / 2} ${EDGE}`,
    `H${FAR - R}${arcTo(FAR, EDGE + R)}`,
    `V${FAR - R}${arcTo(FAR - R, FAR)}`,
    `H${EDGE + R}${arcTo(EDGE, FAR - R)}`,
    `V${EDGE + R}${arcTo(EDGE + R, EDGE)}`,
    `Z`,
].join(``);
</script>

<template>
    <svg :viewBox="`0 0 ${ICON_BOX} ${ICON_BOX}`" fill="none" :stroke-width="STROKE" aria-hidden="true">
        <path :d="LINE" class="stroke-content/12" />
        <!-- Its length is read as 100, so a share of it is a percentage. -->
        <path
            :d="LINE"
            pathLength="100"
            stroke="currentColor"
            stroke-linecap="round"
            :stroke-dasharray="ring === `turning` ? `25 75` : `${ring} 100`"
            :class="ring === `turning` ? `icon-ring-turning` : ``"
        />
    </svg>
</template>

<style scoped>
.icon-ring-turning {
    animation: icon-ring-round 1s linear infinite;
}
/* Slower rather than still: a still arc beside work under way reads as a hung one. */
:root[data-motion="reduced"] .icon-ring-turning {
    animation-duration: 4s;
}
@keyframes icon-ring-round {
    to {
        stroke-dashoffset: -100;
    }
}
</style>
