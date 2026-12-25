<script setup lang="ts">
import { Icon } from "@intentic/extension-ui";
import { t } from "../i18n.js";

/* The player's buttons under a finger: play in the middle with ten seconds either way beside it, the size of a thumb.
   Loop and picture-in-picture stay with the mouse's row, and so does the volume, which a phone has keys for. Drawn over a
   video's picture, or under a recording's timeline. */

const { playing, waiting = false, over = false } = defineProps<{ playing: boolean; waiting?: boolean; over?: boolean }>();
defineEmits<{ toggle: []; skip: [seconds: number] }>();
</script>

<template>
    <div class="flex items-center justify-center gap-8" :class="over ? `text-white` : `text-content`">
        <button
            type="button"
            class="step tabular-nums"
            :class="{ 'bg-black/50': over }"
            :aria-label="t(`mediaViewer.back10Seconds`)"
            @click.stop="$emit(`skip`, -10)"
        >
            −10
        </button>
        <button
            type="button"
            class="play"
            :class="over ? `bg-black/50` : `bg-overlay`"
            :aria-label="playing ? t(`mediaViewer.pause`) : t(`mediaViewer.play`)"
            @click.stop="$emit(`toggle`)"
        >
            <Icon :name="waiting ? `spinner` : playing ? `pause` : `play`" :spin="waiting" />
        </button>
        <button
            type="button"
            class="step tabular-nums"
            :class="{ 'bg-black/50': over }"
            :aria-label="t(`mediaViewer.forward10Seconds`)"
            @click.stop="$emit(`skip`, 10)"
        >
            +10
        </button>
    </div>
</template>

<style scoped>
.play,
.step {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    border-radius: 9999px;
}
.play {
    height: 4.5rem;
    width: 4.5rem;
    font-size: 1.75rem;
}
.step {
    height: 3.25rem;
    width: 3.25rem;
    font-size: 0.9375rem;
    font-weight: 500;
}
.play:active,
.step:active {
    background-color: color-mix(in srgb, currentColor 20%, transparent);
}
</style>
