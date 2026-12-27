<script setup lang="ts">
import { useReducedMotion } from "@intentic/ui/motion";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { CapacityLane, CapacityRow } from "./chatCapacity";
import PaceMark from "../../../../parts/providers/PaceMark.vue";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { formatResetSpan, meterFill, meterTint, meterTrack, remainingFigure, usageTone } from "../../../../models/providers/usage/usageStatus";

// One lane of the capacity rail: its axis label, its bar, its figure and its reset, as four cells of the column's grid.
// A re-read moves it rather than swapping it: the bar, the figure and the tint travel together from the old reading to
// the new one, so the eye sees which lane changed and by how much. When a lane drops, what was just spent stays behind
// as a faint trail that then drains away (the "damage trail" games use), so the size of the loss is seen without a
// delta label the column has no width for. A refill just grows. First paint doesn't animate, since nothing changed.
// Reduced motion snaps straight to the new reading.
// `covered`: the row says something over the label and the bar (ChatCapacityRow's refresh); the figures stay read.
const props = defineProps<{ lane: CapacityLane; row: CapacityRow; covered?: boolean }>();

const reduced = useReducedMotion();

// Long enough to follow, short enough that a refresh doesn't feel slow. The trail waits for the bar to settle, then drains.
const MOVE_MS = 650;
const TRAIL_HOLD_MS = 450;
const TRAIL_MS = 550;

const easeOut = (x: number): number => 1 - (1 - x) ** 3;
const easeInOut = (x: number): number => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);

// Shown is the used percent the drawing reads from; trail is the fill width the faint segment stops at.
const shown = ref(props.lane.percent);
const trail = ref(meterFill(props.lane.percent));
let frame: number | undefined;

const stop = (): void => {
    if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
    }
};
onBeforeUnmount(stop);

watch(
    () => props.lane.percent,
    (next) => {
        stop();
        const from = shown.value;
        const trailFrom = Math.max(trail.value, meterFill(from));
        const target = meterFill(next);
        if (reduced.value || typeof requestAnimationFrame !== `function` || from === next) {
            shown.value = next;
            trail.value = target;
            return;
        }
        // Timed from the first frame's own stamp: rAF's clock is not always performance.now()'s.
        let start: number | undefined;
        const step = (now: number): void => {
            start ??= now;
            const elapsed = Math.max(0, now - start);
            shown.value = from + (next - from) * easeOut(Math.min(1, elapsed / MOVE_MS));
            // Only a loss leaves a trail; a refill grows under it with nothing behind.
            const drain = Math.min(1, Math.max(0, (elapsed - MOVE_MS - TRAIL_HOLD_MS) / TRAIL_MS));
            trail.value = trailFrom > target ? trailFrom + (target - trailFrom) * easeInOut(drain) : meterFill(shown.value);
            frame = elapsed < MOVE_MS + TRAIL_HOLD_MS + TRAIL_MS ? requestAnimationFrame(step) : undefined;
        };
        frame = requestAnimationFrame(step);
    },
);

const tint = computed(() => meterTint(shown.value));
const tone = computed(() => usageTone(shown.value));
const fill = computed(() => meterFill(shown.value));
const axis = computed(() => {
    const { short, scope } = props.lane;
    // Both only where another of the row's limits is on the same models.
    const alone = props.row.lanes.filter((lane) => lane.scope === scope).length === 1;
    return scope === undefined ? short : alone ? scope : `${short} ${scope}`;
});
const figure = computed(() => remainingFigure(shown.value, props.row.stale));

// Undefined when unmeasured or already past. A spent lane keeps it: when it comes back is the one thing left worth saying
// about it.
const reset = computed(() => (props.lane.resetsAt === undefined ? undefined : formatResetSpan(props.lane.resetsAt)));
</script>

<template>
    <!-- The little chart's axis, quieter than the account's name beside it. A limit on some models is named by them, not by
         its length ("Opus", not "wk · Opus"), at the length of a word: its whole name is in the row's sentence. -->
    <!-- Whole families are their vendors' marks: "Gemini" and "Claude and GPT" in words made this column three times as wide
         as "wk" and "5h" need, on every row, out of the bars' width. -->
    <span
        v-if="lane.marks.length > 0"
        v-tooltip.left="lane.label"
        class="flex h-4 items-center gap-1 text-2xs text-subtle transition-opacity motion-reduce:transition-none"
        :class="{ 'opacity-0': covered }"
        aria-hidden="true"
        data-lane-marks
    >
        <ProviderLogo v-for="mark in lane.marks" :key="mark" :provider="mark" class="shrink-0" />
    </span>
    <span v-else class="line-clamp-1 max-w-12 text-3xs leading-4 text-subtle transition-opacity motion-reduce:transition-none" :class="{ 'opacity-0': covered }" aria-hidden="true">
        {{ axis }}
    </span>
    <!-- Drains as turns spend it: the fill is what is left. A spent pool draws no fill and tints its
         track instead, since an empty neutral track reads as "no reading". A nested lane draws thinner,
         since the lane holding it is the headline. -->
    <span class="relative block transition-opacity motion-reduce:transition-none" :class="{ 'opacity-0': covered }" aria-hidden="true">
        <span
            class="relative block overflow-hidden rounded-full transition-colors duration-500 motion-reduce:transition-none"
            :class="[meterTrack(shown), lane.depth > 0 ? `h-0.5` : `h-1`]"
        >
            <!-- What the last re-read took, left behind for a moment before it drains to the new length. -->
            <span
                v-if="trail > fill + 0.1"
                class="ui-meter-fill absolute inset-y-0 left-0 block rounded-full opacity-35"
                :class="tone"
                :style="{ width: `${trail}%`, ...tint }"
                data-meter-trail
            />
            <span class="ui-meter-fill relative block h-full rounded-full" :class="tone" :style="{ width: `${fill}%`, ...tint }" />
        </span>
        <!-- Where an even spend would have the fill by now: past it is room to spare, short of it is spending ahead. -->
        <PaceMark :pace="lane.pace" />
    </span>
    <span class="text-right text-2xs font-medium whitespace-nowrap tabular-nums" :class="tone" :style="tint" aria-hidden="true">{{ figure }}</span>
    <!-- Drawn empty with nothing to say, since it holds its column. -->
    <span class="pl-1.5 text-right text-3xs leading-4 whitespace-nowrap text-subtle tabular-nums" aria-hidden="true">{{ reset }}</span>
</template>
