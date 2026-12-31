<!-- THE BATTERY OF THE BAR, drawn as full as it is (2026-12-31, the owner: "slightly larger battery icon, but with bar that
     person can see % by eye as well as if battery is connected/charging or not"). Until then it was a glyph whose charge never
     changed, a number beside it, and on the charger a bolt in its place. The number is in its hint and its panel.
     In the units and ink of the kit's icons (Icon.vue), so its line is as thick as theirs, only wider than their square. -->
<script setup lang="ts">
import { computed, useId } from "vue";

const { percent, charging } = defineProps<{
    /** How full it is, 0 to 100. */
    percent: number;
    charging: boolean;
}>();

// The room inside the case, and the least that is still seen as some.
const ROOM = 24;
const LEAST = 2;
const fill = computed(() => (percent <= 0 ? 0 : Math.max(LEAST, (Math.min(percent, 100) / 100) * ROOM)));

const BOLT = `M37 2 29.5 13h4.5l-1.5 9L41 10.5h-5.5Z`;
const cut = useId();
</script>

<template>
    <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 42 24"
        class="ui-icon"
        width="1.75em"
        height="1em"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-miterlimit="2"
        focusable="false"
        aria-hidden="true"
    >
        <!-- On the charger a bolt stands where the battery's tip is. Across its middle it covered the charge, and half full
             looked as full did. -->
        <mask v-if="charging" :id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="42" height="24">
            <path d="M0 0h42v24H0Z" fill="white" stroke="none" />
            <path :d="BOLT" fill="black" stroke="black" stroke-width="4" />
        </mask>
        <g :mask="charging ? `url(#${cut})` : undefined">
            <path :d="charging ? `M32 5H2v14h30` : `M2 5h30v14H2Z M36 10v4`" stroke-linecap="square" />
            <rect x="5" y="8" :width="fill" height="8" fill="currentColor" stroke="none" data-battery-fill />
        </g>
        <path v-if="charging" :d="BOLT" fill="currentColor" stroke="none" data-battery-bolt />
    </svg>
</template>
