<!-- One phone rule as it is written or changed: its apps, what holds for them and when, and what happens when it is met. -->
<script setup lang="ts">
import type { PhoneAct, PhoneRule, PhoneRuleKind } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, LeaveAsk, SegmentedControl, TimeField, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { PhoneApp } from "../../models/phone-rules/phoneApps";
import { type DraftGap, draftGap, LIMIT_MINUTES, type RuleDraft, ruleFrom, STREAK_MINUTES } from "../../models/phone-rules/ruleDraft";
import { actWords, dayWord, kindWords, weekDays } from "../../models/phone-rules/phoneRuleWords";
import AppsField from "./AppsField.vue";

const t = useT();

const {
    from,
    told,
    removable = false,
    pending = false,
} = defineProps<{
    from: RuleDraft;
    told?: readonly PhoneApp[] | undefined;
    /** A rule that is kept already can be taken away from here; one being written is only cancelled. */
    removable?: boolean;
    /** The rule goes into a form that is saved as a whole later, so this press only finishes writing it. */
    pending?: boolean;
}>();
const emit = defineEmits<{ save: [rule: PhoneRule]; cancel: []; remove: [] }>();

const draft = ref<RuleDraft>({ ...from });
const changed = computed(() => JSON.stringify(draft.value) !== JSON.stringify(from));
const change = (part: Partial<RuleDraft>): void => {
    draft.value = { ...draft.value, ...part };
};

const kinds = computed(() => {
    const words = kindWords();
    return ([`limit`, `hours`, `streak`, `block`] as const).map((value) => ({ value, label: words[value] }));
});
const acts = computed(() => {
    const words = actWords();
    return ([`stop`, `remind`, `report`] as const).map((value) => ({ value, label: words[value] }));
});

const toggleDay = (day: number): void => {
    const { days } = draft.value;
    change({ days: days.includes(day) ? days.filter((each) => each !== day) : [...days, day] });
};

// What is missing is said once the reader has pressed Save over it, not while they are still on their way there.
const pressed = ref(false);
const gap = computed(() => draftGap(draft.value));
const gapWords = computed((): string | undefined => {
    if (!pressed.value || gap.value === undefined) {
        return undefined;
    }
    const words: Readonly<Record<DraftGap, string>> = {
        apps: t(`phoneRules.editor.needsApps`),
        hours: t(`phoneRules.editor.needsHours`),
        days: t(`phoneRules.editor.needsDays`),
        minutes: t(`phoneRules.editor.needsMinutes`),
    };
    return words[gap.value];
});

const submit = (): void => {
    pressed.value = true;
    if (gap.value === undefined) {
        emit(`save`, ruleFrom(draft.value));
    }
};

// One line a fact: a quiet label in a fixed column and its control beside it, under it on a phone.
const LINE = `flex flex-wrap items-center gap-x-4 gap-y-1.5`;
const LABEL = `w-24 shrink-0 text-xs text-muted`;
</script>

<template>
    <form class="flex flex-col gap-4" @submit.prevent="submit">
        <LeaveAsk :when="changed" @leave="emit(`cancel`)" />
        <div class="flex flex-wrap gap-x-4 gap-y-1.5">
            <span :class="LABEL" class="pt-1.5">{{ t(`phoneRules.editor.apps`) }}</span>
            <AppsField
                :choice="draft.choice"
                :apps="draft.apps"
                :told="told ?? []"
                @update:choice="(choice) => change({ choice })"
                @update:apps="(apps) => change({ apps })"
            />
        </div>

        <div :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.rule`) }}</span>
            <SegmentedControl
                :model-value="draft.kind"
                :options="kinds"
                wrap
                :aria-label="t(`phoneRules.editor.rule`)"
                @update:model-value="(kind: PhoneRuleKind) => change({ kind })"
            />
        </div>

        <div v-if="draft.kind === `hours`" :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.between`) }}</span>
            <span class="flex items-center gap-2 text-xs text-muted">
                <TimeField :model-value="draft.from" :aria-label="t(`phoneRules.editor.from`)" @update:model-value="(from) => change({ from })" />
                {{ t(`phoneRules.editor.and`) }}
                <TimeField :model-value="draft.to" :aria-label="t(`phoneRules.editor.to`)" @update:model-value="(to) => change({ to })" />
            </span>
        </div>

        <label v-if="draft.kind === `limit`" :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.minutes`) }}</span>
            <input
                type="number"
                inputmode="numeric"
                :min="LIMIT_MINUTES.min"
                :max="LIMIT_MINUTES.max"
                :value="draft.minutes"
                :class="ui.input({ size: `sm` }, `w-20 tabular-nums`)"
                @input="change({ minutes: ($event.target as HTMLInputElement).valueAsNumber })"
            />
        </label>

        <template v-if="draft.kind === `streak`">
            <label :class="LINE">
                <span :class="LABEL">{{ t(`phoneRules.editor.minutes`) }}</span>
                <input
                    type="number"
                    inputmode="numeric"
                    :min="STREAK_MINUTES.min"
                    :max="STREAK_MINUTES.max"
                    :value="draft.streak"
                    :class="ui.input({ size: `sm` }, `w-20 tabular-nums`)"
                    @input="change({ streak: ($event.target as HTMLInputElement).valueAsNumber })"
                />
            </label>
            <label v-if="draft.act === `stop`" :class="LINE">
                <span :class="LABEL">{{ t(`phoneRules.editor.rest`) }}</span>
                <input
                    type="number"
                    inputmode="numeric"
                    :min="STREAK_MINUTES.min"
                    :max="STREAK_MINUTES.max"
                    :value="draft.rest"
                    :class="ui.input({ size: `sm` }, `w-20 tabular-nums`)"
                    @input="change({ rest: ($event.target as HTMLInputElement).valueAsNumber })"
                />
            </label>
        </template>

        <div v-if="draft.kind === `hours` || draft.kind === `limit`" :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.days`) }}</span>
            <div class="flex flex-wrap gap-1.5">
                <button
                    v-for="day in weekDays()"
                    :key="day"
                    type="button"
                    :class="ui.chip({ on: draft.days.includes(day) })"
                    :aria-pressed="draft.days.includes(day)"
                    @click="toggleDay(day)"
                >
                    {{ dayWord(day) }}
                </button>
            </div>
        </div>

        <div :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.then`) }}</span>
            <SegmentedControl
                :model-value="draft.act"
                :options="acts"
                wrap
                :aria-label="t(`phoneRules.editor.then`)"
                @update:model-value="(act: PhoneAct) => change({ act })"
            />
        </div>

        <label :class="LINE">
            <span :class="LABEL">{{ t(`phoneRules.editor.name`) }}</span>
            <input
                type="text"
                maxlength="80"
                autocomplete="off"
                :value="draft.name"
                :placeholder="t(`phoneRules.editor.optional`)"
                :class="ui.input({ size: `sm` }, `min-w-0 flex-1 basis-48`)"
                @input="change({ name: ($event.target as HTMLInputElement).value })"
            />
        </label>

        <p v-if="gapWords !== undefined" role="alert" class="text-xs text-danger">{{ gapWords }}</p>

        <div class="flex flex-wrap items-center gap-2">
            <button v-if="removable" type="button" :class="ui.textButton({ size: `xs`, tone: `danger`, flush: true })" @click="emit(`remove`)">
                {{ t(`phoneRules.editor.remove`) }}
            </button>
            <span class="ml-auto flex items-center gap-2">
                <Button type="button" size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="emit(`cancel`)" />
                <Button
                    type="submit"
                    size="small"
                    :tier="pending ? `boring` : `accent`"
                    :label="pending ? t(`ui.action.done`) : t(`ui.action.save`)"
                />
            </span>
        </div>
    </form>
</template>
