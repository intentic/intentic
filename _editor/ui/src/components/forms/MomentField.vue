<!-- One moment on the reader's own clock, as a day off the month's grid and a time of day beside it: when a one-time wake fires, when an automation ends, when an approved post goes out. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useT } from "../../i18n/index.js";
import { dayOf, instantOf, localInputOf } from "../../lib/clock.js";
import DatePicker from "./DatePicker.vue";
import TimeField from "./TimeField.vue";

const t = useT();

const { min, time: defaultTime = `09:00` } = defineProps<{
    /** The first moment that may be picked; days before it cannot be pressed. */
    min?: number | undefined;
    /** The time a day picked alone takes. */
    time?: string;
}>();

// The reader's wall clock ("2026-10-28T09:00", lib/clock.ts `localInputOf` and `instantOf`). Blank until both halves are known.
const moment = defineModel<string>({ required: true });

const dayOfMoment = (value: string): number | undefined => {
    if (value === ``) {
        return undefined;
    }
    const at = instantOf(`${value.slice(0, 10)}T00:00`);
    return Number.isNaN(at) ? undefined : at;
};

// Keeps the chosen day across a temporary time clear, while `moment` itself clears so callers never save a stale clock.
const heldDay = ref<number | undefined>(dayOfMoment(moment.value));
watch(moment, (next) => {
    const parsed = dayOfMoment(next);
    if (parsed !== undefined) {
        heldDay.value = parsed;
    }
});

const day = computed<number | undefined>({
    get: () => dayOfMoment(moment.value) ?? heldDay.value,
    set: (picked) => {
        heldDay.value = picked;
        if (picked === undefined) {
            moment.value = ``;
            return;
        }
        moment.value = `${localInputOf(picked).slice(0, 10)}T${clock.value === `` ? defaultTime : clock.value}`;
    },
});
const clock = computed<string>({
    get: () => moment.value.slice(11, 16),
    set: (typed) => {
        if (typed === ``) {
            moment.value = ``;
            return;
        }
        // A time typed before a day is picked lands on the earliest pickable day that holds it (respecting `min` and now).
        const floor = min === undefined ? Date.now() : Math.max(Date.now(), min);
        const on = day.value ?? dayOf(floor);
        const [hours = 0, minutes = 0] = typed.split(`:`).map(Number);
        let at = new Date(on).setHours(hours, minutes, 0, 0);
        if (day.value === undefined && at <= floor) {
            const next = new Date(at);
            next.setDate(next.getDate() + 1);
            at = next.getTime();
        }
        heldDay.value = dayOf(at);
        moment.value = localInputOf(at);
    },
});
</script>

<template>
    <div class="flex flex-wrap items-start gap-x-6 gap-y-3">
        <DatePicker v-model="day" :min="min" class="w-64" />
        <label class="flex flex-col gap-1">
            <span class="text-xs text-subtle">{{ t(`ui.momentField.at`) }}</span>
            <TimeField v-model="clock" :aria-label="t(`ui.momentField.time`)" />
        </label>
    </div>
</template>
