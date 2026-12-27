<!-- ChoiceRows: one answer of a few, each a row with its title over one line of what it means, the pick inked (its title heavier) with a
     filled check. For the answer a surface is ABOUT, the kind that changes how something behaves, on a surface that IS
     that question (a sandbox's Hands-off / Hands-on in its dialog and popover, a computer's Full control / Observe on its
     card), where the reader needs the line under each title to choose, or sees what each does drawn right below (the
     computer's grants). Not on a settings page of row groups: there an
     answer is a row's control like every setting beside it, the pick's line as the row's description (the guardrails'
     Comfort / Secure, the Privacy shield's Off / Watch / On); tiles there were rejected twice as unlike every other
     block (2026-12-15). A SegmentedControl's pills are for how a surface is SHOWN (Simple / Advanced, Preview / Source,
     a filter) or a short value whose words say it all; drawing an answer of this kind as pills left it looking the same as
     the view switch beside it (2026-12-09). Side by side once its own width has room, stacked under it; arrows move the
     pick, as in any radio group.
     A row may lead with a face (`#lead`, given the row) where the answer is a WHO (Intentic or the reader), and carry a
     `tag` beside its title saying who it suits, so the rows can be told apart at a glance before their lines are read
     (2026-12-09, the owner: the new sandbox dialog was "too much text instead of visuals"). -->
<script setup lang="ts" generic="T extends string">
import { computed, ref, type VNode } from "vue";
import StatusBadge from "../feedback/StatusBadge.vue";
import { CHOICE_MARK, type ChoiceRow } from "./choiceRows.js";

const {
    options,
    labelledBy,
    label,
    disabled = false,
    across = `lg`,
} = defineProps<{
    options: readonly ChoiceRow<T>[];
    /** The id of the heading naming the question; else `label` names it for a screen reader. */
    labelledBy?: string | undefined;
    label?: string | undefined;
    disabled?: boolean;
    /** The container width from which the rows stand side by side: `sm` for a narrow pane's two or three short rows;
     *  `never` for a panel that is narrow by design (a popover, a compact dialog), where side by side would break every
     *  title over two lines and the notes over three (the Share panel, 2026-12-14). */
    across?: `sm` | `lg` | `never`;
}>();
const pick = defineModel<T | undefined>({ required: true });

// Literal classes, so Tailwind sees them.
const ACROSS = { sm: `@sm:auto-cols-fr @sm:grid-flow-col @sm:gap-x-1`, lg: `@lg:auto-cols-fr @lg:grid-flow-col @lg:gap-x-1`, never: `` } as const;

/** A row pressed (a click, Enter or Space), the current pick's included, which the model alone does not report: for a row
 *  that does something when pressed, as a Custom row opening the switches it stands for. An arrow only moves the pick. */
const emit = defineEmits<{ press: [value: T] }>();
const slots = defineSlots<{ lead?(props: { readonly option: ChoiceRow<T>; readonly on: boolean; readonly mark: number }): VNode[] }>();

const usable = computed(() => options.filter((option) => option.disabled !== true));
// One tab stop: the pick, or the first usable row while nothing usable is picked.
const stop = computed(() => (usable.value.some((option) => option.value === pick.value) ? pick.value : usable.value[0]?.value));

const choose = (option: ChoiceRow<T>): void => {
    if (!disabled && option.disabled !== true) {
        pick.value = option.value;
    }
};
const press = (option: ChoiceRow<T>): void => {
    choose(option);
    if (!disabled && option.disabled !== true) {
        emit(`press`, option.value);
    }
};

const group = ref<HTMLElement>();
const FORWARD = new Set([`ArrowDown`, `ArrowRight`]);
const BACK = new Set([`ArrowUp`, `ArrowLeft`]);
const step = (event: KeyboardEvent): void => {
    const by = FORWARD.has(event.key) ? 1 : BACK.has(event.key) ? -1 : 0;
    if (by === 0 || disabled || usable.value.length === 0) {
        return;
    }
    event.preventDefault();
    const at = usable.value.findIndex((option) => option.value === pick.value);
    const count = usable.value.length;
    // From no usable pick, forward lands on the first row and back on the last.
    const next = usable.value[at === -1 ? (by === 1 ? 0 : count - 1) : (at + by + count) % count];
    if (next !== undefined) {
        choose(next);
        group.value?.querySelector<HTMLButtonElement>(`[data-choice="${next.value}"]`)?.focus();
    }
};
</script>

<template>
    <div class="@container">
        <div
            ref="group"
            role="radiogroup"
            :aria-labelledby="labelledBy"
            :aria-label="labelledBy === undefined ? label : undefined"
            class="-mx-2.5 grid grid-cols-1 gap-0.5"
            :class="ACROSS[across]"
            @keydown="step"
        >
            <button
                v-for="option in options"
                :key="option.value"
                type="button"
                role="radio"
                :aria-checked="pick === option.value"
                :tabindex="stop === option.value ? 0 : -1"
                :disabled="disabled || option.disabled === true"
                class="ui-row-select ui-off flex w-full min-w-0 items-start gap-3 rounded-lg px-2.5 py-2 text-left text-sm max-md:py-2.5"
                :class="{ 'ui-row-select-on': pick === option.value }"
                :data-choice="option.value"
                @click="press(option)"
            >
                <span v-if="slots.lead" class="flex shrink-0 self-center"><slot name="lead" :option="option" :on="pick === option.value" :mark="CHOICE_MARK" /></span>
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span class="text-sm font-medium text-content" data-select-title>{{ option.title }}</span>
                        <StatusBadge v-if="option.tag" variant="neutral" size="xs" :label="option.tag" data-choice-tag />
                    </span>
                    <span v-if="option.note" class="text-xs leading-snug text-muted">{{ option.note }}</span>
                </span>
                <Icon
                    :name="pick === option.value ? `check-circle` : `circle`"
                    class="shrink-0 text-sm"
                    :class="pick === option.value ? `text-accent` : `text-subtle`"
                />
            </button>
        </div>
    </div>
</template>
