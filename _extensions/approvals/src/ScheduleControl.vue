<!-- When an item goes, said as the reader would ("Right after you approve", "Fri, 14:00"); a press opens the day and time to change it to. -->
<script setup lang="ts">
import {
    Button,
    formatDateTime,
    formatTimestamp,
    formatWeekdayTime,
    instantOf,
    localInputOf,
    MomentField,
    ResponsiveOverlay,
    ui,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "./i18n.js";

const { at, fixed = false } = defineProps<{
    /** Epoch ms, or absent: an item with no date goes ahead as soon as the executor picks it up. */
    at?: number;
    /** Names the row this belongs to, for the control's accessible label. */
    label: string;
    /** For a reader who may not change it: the time as words. */
    fixed?: boolean;
}>();

// undefined clears the date rather than leaving the old one in place.
const emit = defineEmits<{ change: [at: number | undefined] }>();

const editing = ref(false);
const trigger = ref<HTMLButtonElement | null>(null);

/* A calendar date alone ("Aug 5, 2026, 14:00") is unreadable at a glance over the horizon this queue works across: the next few days. */
const WEEK = 7 * 24 * 3_600_000;
const words = (ms: number): string => {
    const ahead = ms - Date.now();
    if (ahead < 0) {
        return t(`scheduleControl.dueNow`);
    }
    return ahead < WEEK ? formatWeekdayTime(ms) : formatDateTime(ms);
};

// What the open panel holds, on the reader's own clock; the file stores epoch ms.
const moment = ref(``);
const now = ref(Date.now());
const chosen = computed(() => instantOf(moment.value));
// An approved item dated in the past goes out the moment it is written, so a time already gone is never taken from here.
const passed = computed(() => chosen.value <= now.value);

const toggle = (): void => {
    now.value = Date.now();
    moment.value = at === undefined ? `` : localInputOf(at);
    editing.value = !editing.value;
};
const commit = (ms: number | undefined): void => {
    now.value = Date.now();
    if (ms !== undefined && !(ms > now.value)) {
        return;
    }
    editing.value = false;
    emit(`change`, ms);
};
</script>

<template>
    <span v-if="fixed" class="text-xs text-muted">{{ at === undefined ? t(`scheduleControl.onApproval`) : words(at) }}</span>
    <button
        v-else
        ref="trigger"
        type="button"
        :class="ui.textButton({ tone: `quiet` })"
        :aria-label="t(`scheduleControl.goAheadAt`, { label })"
        :aria-expanded="editing"
        v-tooltip.top="at === undefined ? t(`scheduleControl.setTime`) : formatTimestamp(at)"
        @click="toggle"
    >
        <Icon name="clock" />
        {{ at === undefined ? t(`scheduleControl.onApproval`) : words(at) }}
        <Icon name="chevron-down" class="text-2xs" />
    </button>
    <ResponsiveOverlay v-model="editing" :anchor="trigger ?? undefined" :header="t(`scheduleControl.goAheadAt`, { label })" side="bottom" padded>
        <div class="flex flex-col gap-3">
            <MomentField v-model="moment" :min="now" />
            <p v-if="passed" class="ui-field-error"><Icon name="exclamation-triangle" class="text-2xs" /> {{ t(`scheduleControl.passed`) }}</p>
            <div class="flex items-center justify-end gap-2">
                <Button v-if="at !== undefined" size="small" tier="boring" :label="t(`scheduleControl.noDate`)" @click="commit(undefined)" />
                <Button size="small" tier="accent" :label="t(`scheduleControl.setTime`)" :disabled="!(chosen > now)" @click="commit(chosen)" />
            </div>
        </div>
    </ResponsiveOverlay>
</template>
