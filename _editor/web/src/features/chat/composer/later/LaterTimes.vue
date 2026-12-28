<script setup lang="ts">
import { Icon, ui, useDevice } from "@intentic/ui";
import { formatClock, formatDayMonth, formatWeekday, formatWeekdayDayMonth, formatWeekdayTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";
import { computed, onMounted, ref } from "vue";
import { type ResetChoice, resetSendAt, sameMinute } from "../../../../models/conversations/drafts/resetChoices";
import { hourChoices, type SendLater, waitText } from "../../../../models/conversations/drafts/sendLater";
import { addDays, dayOf, typedInstant } from "./laterCalendar";
import ResetExplainer from "./ResetExplainer.vue";

/* THE TIMES A MESSAGE CAN GO AT, THE EXACT ONES AND THE ROUND ONES ALIKE. A minute off the hour used to be the small field
   under twelve hours, and the commonest one, the minute an allowance is back, had to be looked up and typed
   (2026-12-27, the owner). So the field heads the panel, each reset ahead is a row with its minutes worked out
   (resetChoices.ts), an hour before it and just after, each in the column that says which, and the hours are one short
   word each, by the day they fall on. How far off a time is stands in the field while its press is pointed at, rather
   than under every hour. */

const props = defineProps<{
    now: number;
    // The time already picked, marked on its press, or said by the field where no press names it.
    picked?: number | undefined;
    resets: readonly ResetChoice[];
    // Whether a chat sent an hour before a reset is still in the provider's cache after it.
    staysWarm?: boolean;
    // The hours start after this instant: the reset a held turn waits out, an hour before which would only be refused again.
    from?: number | undefined;
}>();
const emit = defineEmits<{ pick: [later: SendLater] }>();

const t = useT();

// Past tomorrow only where the hours start after a reset days away, so such a day says its date.
const dayName = (day: number): string => {
    const today = dayOf(props.now);
    if (day === today) {
        return t(`chat.sendLater.today`);
    }
    return day === addDays(today, 1) ? t(`chat.sendLater.tomorrow`) : formatWeekdayDayMonth(day);
};
const days = computed(() => [...Map.groupBy(hourChoices(props.now, props.from), dayOf)].map(([day, hours]) => ({ label: dayName(day), hours })));

const isPicked = (at: number): boolean => props.picked !== undefined && sameMinute(props.picked, at);
// A minute that is a reset's is that reset, typed or pressed as an hour: a reset a second short of 23:00 is not back at it.
const pick = (at: number): void => emit(`pick`, resetSendAt(props.resets, at) ?? { kind: `at`, at });

// The first reset with an hour before it left: with none (every one spent, or due within the hour), that column goes.
const paired = computed(() => props.resets.find((reset) => reset.before !== undefined));

// One reset's row. Its two times nearly always fall on one day, said once beside the name (none said is today, as on a
// booked time everywhere): with a date in both columns a monthly plan's names were cut to a letter. A time on another day
// than the row's says its own.
const resetRows = computed(() =>
    props.resets.map(({ label, before, after }) => {
        const today = dayOf(props.now);
        const day = dayOf((before ?? after).at) === today ? today : dayOf(after.at);
        const clock = (at: number): string => (dayOf(at) === day ? formatClock(at) : formatWeekdayTime(at));
        const sides = [
            ...(before === undefined ? [] : [{ side: `before`, send: before, clock: clock(before.at), column: `col-start-2` } as const]),
            { side: `after`, send: after, clock: clock(after.at), column: `-col-end-1` } as const,
        ];
        return { label, after, day: day === today ? undefined : day < addDays(today, 7) ? formatWeekday(day) : formatDayMonth(day), sides };
    }),
);

const said = (at: number): string => `${formatUntil(at, props.now)} · ${waitText(at, props.now)}`;

// A time typed: its next one, today while still ahead, else tomorrow.
const typed = ref(``);
const typedAt = computed(() => typedInstant(typed.value, props.now));
const typedBad = computed(() => typed.value.trim() !== `` && typedAt.value === undefined);
// The press pointed at, or the time picked, said where a time would be typed.
const pointed = ref<number>();
const placeholder = computed(() => {
    const at = pointed.value ?? props.picked;
    return at === undefined ? t(`chat.sendLater.typeHint`) : said(at);
});
const pickTyped = (): void => {
    if (typedAt.value !== undefined) {
        pick(typedAt.value);
    }
};

// Where there is a keyboard, the panel opens on the field, so a time and Enter book it; a phone's sheet does not raise
// its keyboard for a reader who came to press one.
const { mobile, coarse } = useDevice();
const field = ref<HTMLInputElement>();
onMounted(() => {
    if (!mobile.value && !coarse.value) {
        field.value?.focus({ preventScroll: true });
    }
});
</script>

<template>
    <div class="flex flex-col" @pointerleave="pointed = undefined" @focusout="pointed = undefined">
        <div class="relative mx-1 mt-1 mb-2 flex items-center">
            <Icon name="clock" class="pointer-events-none absolute left-2.5 text-xs text-subtle" />
            <input
                ref="field"
                v-model="typed"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                spellcheck="false"
                maxlength="8"
                :placeholder="placeholder"
                :aria-label="t(`chat.sendLater.sendAt`)"
                :aria-invalid="typedBad"
                :class="[ui.input({ size: `sm` }), `w-full pl-8 tabular-nums`, typedBad ? `ui-field-error-box` : ``]"
                @keydown.enter.prevent="pickTyped()"
            />
            <!-- What was typed, read back: when that is, or how to write one. -->
            <span class="absolute right-1 flex items-center gap-1 text-2xs tabular-nums" aria-live="polite">
                <span v-if="typedBad" class="pr-1.5 text-warning">{{ t(`chat.sendLater.typeTime`) }}</span>
                <template v-else-if="typedAt !== undefined">
                    <span class="text-content">{{ said(typedAt) }}</span>
                    <button
                        type="button"
                        class="composer-ghost size-6 shrink-0 max-md:size-9"
                        v-tooltip.top="t(`chat.sendLater.typedSet`)"
                        :aria-label="t(`chat.sendLater.typedSet`)"
                        @click="pickTyped()"
                    >
                        <Icon name="check" class="text-xs text-link" />
                    </button>
                </template>
            </span>
        </div>

        <!-- Around each reset: a row per allowance, and a column per side of it, headed by which side that is. -->
        <div
            v-if="resets.length > 0"
            class="grid items-baseline px-1"
            :class="paired === undefined ? `grid-cols-[minmax(0,1fr)_auto]` : `grid-cols-[minmax(0,1fr)_auto_auto]`"
            role="group"
            :aria-label="t(`chat.sendLater.reset`)"
        >
            <div class="col-span-full grid grid-cols-subgrid items-center pt-1 pb-0.5 text-2xs font-medium text-subtle">
                <span class="flex items-center gap-1.5 px-1.5">
                    {{ t(`chat.sendLater.reset`) }}
                    <ResetExplainer v-if="paired?.before !== undefined" :before="paired.before.at" :after="paired.after.at" :now="now" :stays-warm="staysWarm" />
                </span>
                <span v-if="paired !== undefined" class="flex items-center justify-end gap-1 px-2">
                    <Icon v-if="staysWarm" name="sun" class="text-link" />{{ t(`chat.sendLater.before`) }}
                </span>
                <span class="px-2 text-right">{{ t(`chat.sendLater.after`) }}</span>
            </div>
            <template v-for="{ label, after, day, sides } in resetRows" :key="after.at">
                <!-- How far off it is stands only where it fits whole: it wraps out of a line one row high. -->
                <span class="col-start-1 flex h-lh min-w-0 items-baseline gap-x-2 overflow-hidden px-1.5 text-sm md:text-xs" :class="{ 'flex-wrap': day === undefined }">
                    <span class="max-w-full truncate text-muted">{{ label }}</span>
                    <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ day ?? waitText(after.at, now) }}</span>
                </span>
                <button
                    v-for="{ side, send, clock, column } in sides"
                    :key="side"
                    type="button"
                    class="ui-row-select flex justify-end rounded-lg px-2 py-1.5 max-md:py-3"
                    :class="[column, { 'ui-row-select-on': isPicked(send.at) }]"
                    :aria-label="`${label}, ${t(`chat.sendLater.${side}`)}, ${said(send.at)}`"
                    :aria-pressed="isPicked(send.at)"
                    :data-later-reset="side"
                    @pointerenter="pointed = send.at"
                    @focus="pointed = send.at"
                    @click="emit(`pick`, send)"
                >
                    <span data-select-title class="text-sm text-content tabular-nums md:text-xs">{{ clock }}</span>
                </button>
            </template>
        </div>

        <div v-for="day in days" :key="day.label" class="grid grid-cols-6 px-1 pt-1.5" role="group" :aria-label="day.label">
            <p class="col-span-6 px-1.5 pt-1 pb-0.5 text-2xs font-medium text-subtle">{{ day.label }}</p>
            <button
                v-for="at in day.hours"
                :key="at"
                type="button"
                class="ui-row-select flex justify-center rounded-lg py-1.5 max-md:py-3"
                :class="{ 'ui-row-select-on': isPicked(at) }"
                :aria-label="said(at)"
                :aria-pressed="isPicked(at)"
                @pointerenter="pointed = at"
                @focus="pointed = at"
                @click="pick(at)"
            >
                <span data-select-title class="text-sm text-content tabular-nums md:text-xs">{{ formatClock(at) }}</span>
            </button>
        </div>
    </div>
</template>
