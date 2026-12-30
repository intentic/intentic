<script setup lang="ts">
import { computed } from "vue";
import { METER_TONES, type MeterTone } from "./meterTones.js";

// How close a quantity is to its limit, as a bar: the fill says how close, the track a lighter step of the same tone
// is the room left. One drawing for every meter in the app, so a disk, a CPU and a share of memory read the same way.
// Width is the caller's (a class on the element); height is the size. Named, it is a `meter` a screen reader speaks;
// unnamed, it repeats a figure printed beside it and hides.

const {
    value,
    held,
    tone = `accent`,
    size = `sm`,
    label,
    valuetext,
    grow = false,
    growStep = 0,
} = defineProps<{
    // The filled share, 0 to 1; undefined (not measured) draws an empty track.
    value: number | undefined;
    // How far the part of the fill that stays reaches, 0 to 1. The fill past it is given back when something needs the
    // room (a file cache, a disk's leftovers) and is drawn lighter, between the fill and its track. Absent, all of it stays.
    held?: number | undefined;
    tone?: MeterTone;
    // `sm` is the dense 4px bar of a status line or a figure list, `md` the 8px bar a card stands on its own.
    size?: `sm` | `md`;
    label?: string;
    // What the fill means in words ("12 GB of 40 GB"), spoken instead of a bare percentage.
    valuetext?: string;
    // The fill extends from empty as the meter is drawn (motion.css `ui-grow-x`), for a meter that is a figure the
    // reader came to read (a disk's use, a breakdown under it), `growStep` places away from the first of its figure, so
    // a column of meters fills top to bottom. Off, a meter is simply there; either way a new value glides.
    grow?: boolean;
    growStep?: number;
}>();

const whole = (share: number | undefined): number | undefined =>
    share === undefined || !Number.isFinite(share) ? undefined : Math.round(Math.min(1, Math.max(0, share)) * 100);
const percent = computed(() => whole(value));
// Never past the fill it is part of.
const heldPercent = computed(() => {
    const reach = whole(held);
    return reach === undefined || percent.value === undefined ? undefined : Math.min(reach, percent.value);
});
</script>

<template>
    <div
        class="relative overflow-hidden rounded-full"
        :class="[METER_TONES[tone].track, size === `md` ? `h-2` : `h-1`]"
        v-bind="
            label === undefined
                ? { 'aria-hidden': 'true' }
                : {
                      role: 'meter',
                      'aria-label': label,
                      'aria-valuemin': 0,
                      'aria-valuemax': 100,
                      'aria-valuenow': percent ?? 0,
                      'aria-valuetext': valuetext,
                  }
        "
    >
        <div
            v-if="heldPercent !== undefined"
            class="absolute inset-0 rounded-full"
            :class="[METER_TONES[tone].soft, grow ? `ui-grow-slide` : `transition-transform duration-500`]"
            :style="{ transform: `translateX(${(percent ?? 0) - 100}%)`, ...(grow ? { '--ui-grow-i': growStep } : {}) }"
        />
        <!-- Full-width fill slid left behind the track's clip so both growth and live updates run on the compositor with zero layout reflow. -->
        <div
            class="relative h-full w-full rounded-full"
            :class="[METER_TONES[tone].fill, grow ? `ui-grow-slide` : `transition-transform duration-500`]"
            :style="{ transform: `translateX(${(heldPercent ?? percent ?? 0) - 100}%)`, ...(grow ? { '--ui-grow-i': growStep } : {}) }"
        />
        <!-- Marks laid over the fill: a threshold, the steps of a plan. -->
        <slot />
    </div>
</template>
