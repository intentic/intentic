<!-- A pane that says when what it shows may be out of date: a hairline breathing along its top edge while a newer answer is slow to come, and to its owner (`stale`) as of when the shown answer is, once that is worth reading. Every read with an answer on screen reports to it (freshness.ts); the content itself is never dimmed or animated. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, provide, type Ref, ref, shallowReactive, watch } from "vue";
import { useNow } from "../../composables/useNow.js";
import { useLoadingReveal } from "../../composables/loadingReveal.js";
import { FRESHNESS_SCOPE, type ReadFreshness, type StaleAnswer } from "./freshness.js";

// An answer this young when its refresh began was confirmed a moment ago (a poll, a push right after a write): checking
// it again says nothing about whether it is true, and drawing every poll would draw the line all day.
const ROUTINE_REFRESH_MS = 10_000;
// A refresh shorter than this (plus the reveal's own delay) is never drawn. What it stands over is already readable, so
// under a second a reader stays in their flow and any mark at all is only a flicker at the edge of the eye.
const LINE_AFTER_MS = 1_000;
// A refresh still out after this has stopped being a blip, and how old the shown answer is becomes worth saying.
const AGE_AFTER_MS = 3_000;
// Younger than this, the age is "just now" and saying it would only add noise.
const STALE_AFTER_MS = 60_000;

const { lostAt } = defineProps<{
    /**
     * When the sandbox last stopped answering this session. Until then the live stream kept what was shown true, so an
     * answer fetched earlier is still as of that moment, not as of when it was fetched.
     */
    lostAt?: number | undefined;
}>();

const emit = defineEmits<{
    /** What is shown is old and nothing newer has come; undefined once it is true again. The app floats the words, never the frame. */
    stale: [answer: StaleAnswer | undefined];
}>();

const reads = shallowReactive(new Set<() => ReadFreshness>());
provide(FRESHNESS_SCOPE, { join: (read) => reads.add(read), leave: (read) => reads.delete(read) });

const shown = computed(() => [...reads].map((read) => read()).filter((read) => read.shown));
// Answers being checked that were not just confirmed: the ones a slow refresh leaves in doubt.
const checking = computed(() =>
    shown.value.filter((read) => read.refreshingSince !== undefined && read.refreshingSince - (read.updatedAt ?? 0) >= ROUTINE_REFRESH_MS),
);
const checkingSince = computed(() =>
    checking.value.length === 0 ? undefined : Math.min(...checking.value.map((read) => read.refreshingSince ?? Date.now())),
);
const failed = computed(() => shown.value.filter((read) => read.refreshError !== undefined));

// True once `after` has passed since `since`, false again the moment `since` is gone or moves.
const dueAfter = (since: () => number | undefined, after: number): Ref<boolean> => {
    const due = ref(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    watch(
        since,
        (start) => {
            clearTimeout(timer);
            due.value = false;
            if (start === undefined) {
                return;
            }
            const wait = start + after - Date.now();
            if (wait <= 0) {
                due.value = true;
                return;
            }
            timer = setTimeout(() => (due.value = true), wait);
        },
        { immediate: true },
    );
    onBeforeUnmount(() => clearTimeout(timer));
    return due;
};

const slow = dueAfter(() => checkingSince.value, LINE_AFTER_MS);
const long = dueAfter(() => checkingSince.value, AGE_AFTER_MS);
// The reveal's floor holds the line long enough to register once drawn, so a refresh ending just after it never blinks.
const line = useLoadingReveal(
    slow,
    computed(() => ``),
);

// What is in doubt, and as of when it was last known true.
const doubted = computed((): readonly ReadFreshness[] => [...(long.value ? checking.value : []), ...failed.value]);
const asOf = computed((): number | undefined => {
    const known = doubted.value.flatMap((read) => (read.updatedAt === undefined ? [] : [Math.max(read.updatedAt, lostAt ?? 0)]));
    return known.length === 0 ? undefined : Math.min(...known);
});
const now = useNow(() => asOf.value !== undefined, 60_000);
const old = computed(() => asOf.value !== undefined && now.value - asOf.value >= STALE_AFTER_MS);
const failure = computed(() => failed.value[0]?.refreshError);

watch(
    [old, asOf, failure],
    () => emit(`stale`, old.value && asOf.value !== undefined ? { asOf: asOf.value, error: failure.value } : undefined),
    { immediate: true },
);
</script>

<template>
    <slot />
    <!-- Over the pane, never in its flow: drawing it must not move a pixel of what the reader is looking at. Fades in and
         out on the house clock rather than cutting, so its coming and going draws no eye either. -->
    <Transition leave-active-class="transition-opacity duration-(--motion-base)" leave-to-class="opacity-0">
        <div
            v-if="line"
            class="ui-freshness-edge ui-enter-fade pointer-events-none absolute inset-x-0 top-0 z-20 h-px"
            :class="failure === undefined ? `` : `ui-freshness-edge-warn`"
            aria-hidden="true"
        />
    </Transition>
</template>
