<script setup lang="ts">
import { Icon, ui, useDevice } from "@intentic/ui";
import { formatClock, formatWeekdayDayMonth } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";
import { computed, onMounted, ref } from "vue";
import { type ResetChoice, sameMinute } from "../../../../models/conversations/drafts/resetChoices";
import { hourChoices, type SendLater, waitText } from "../../../../models/conversations/drafts/sendLater";
import { addDays, dayOf, typedInstant } from "./laterCalendar";

/* THE TIMES A MESSAGE CAN GO AT, THE EXACT ONES AND THE ROUND ONES ALIKE. A minute off the hour used to be the small field
   under twelve hours, and the commonest one, the minute an allowance is back, had to be looked up and typed
   (2026-12-27, the owner). So the field heads the panel, each reset ahead is a row with its minute worked out
   (resetChoices.ts), and the hours are one short word each, by the day they fall on. How far off a time is stands in the
   field while its press is pointed at, rather than under every hour. */

const props = defineProps<{
    now: number;
    // The time already picked, marked on its press, or said by the field where no press names it.
    picked?: number | undefined;
    resets: readonly ResetChoice[];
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
const pick = (at: number): void => emit(`pick`, props.resets.find((reset) => sameMinute(reset.later.at, at))?.later ?? { kind: `at`, at });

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

        <!-- When the allowance is back: one row per reset ahead, its minute first, in the column the hours start in. -->
        <div v-if="resets.length > 0" class="grid grid-cols-[auto_minmax(0,1fr)_auto]" role="group" :aria-label="t(`chat.sendLater.afterReset`)">
            <p class="col-span-3 px-2.5 pt-1 pb-0.5 text-2xs font-medium text-subtle">{{ t(`chat.sendLater.afterReset`) }}</p>
            <button
                v-for="{ label, later } in resets"
                :key="later.at"
                type="button"
                class="ui-row-select col-span-3 grid grid-cols-subgrid items-baseline gap-x-3 rounded-lg px-2.5 py-1.5 text-left max-md:py-3"
                :class="{ 'ui-row-select-on': isPicked(later.at) }"
                :aria-label="`${label}, ${said(later.at)}`"
                :aria-pressed="isPicked(later.at)"
                data-later-reset
                @pointerenter="pointed = later.at"
                @focus="pointed = later.at"
                @click="emit(`pick`, later)"
            >
                <span data-select-title class="text-sm text-content tabular-nums md:text-xs">{{
                    dayOf(later.at) === dayOf(now) ? formatClock(later.at) : formatUntil(later.at, now)
                }}</span>
                <span class="truncate text-sm text-muted md:text-xs">{{ label }}</span>
                <span class="text-right text-2xs text-subtle tabular-nums">{{ waitText(later.at, now) }}</span>
            </button>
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
