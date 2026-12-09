<!-- What a computer's agents may do, as a posture: a radio group of rows drawn as the sandbox's own Hands-off / Hands-on
     choice is (parts/sandbox/ModeChoice.vue), title over one line of what it means, the pick tinted with a filled check.
     A row, never a pill: this is the answer the card is about, where the Simple | Advanced pill above it is only how much
     of the card to show. Switches no posture spells add a third row, Custom, which is the pick until one is pressed. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

const t = useT();

const {
    options,
    labelledBy,
    advanced = false,
} = defineProps<{
    options: readonly { readonly value: string; readonly label: string }[];
    /** The id of the heading naming the question. */
    labelledBy: string;
    /** Every switch is already drawn below, so Custom's line points there rather than at Advanced. */
    advanced?: boolean;
}>();
/** The posture the switches spell, or `` while they are a mix of their own. */
const preset = defineModel<string>({ required: true });
const emit = defineEmits<{ custom: [] }>();

const noteOf = (value: string): string =>
    value === `full` ? t(`capabilities.hostAccess.fullNote`) : value === `observe` ? t(`capabilities.hostAccess.observeNote`) : ``;

// Full control first: the answer for a computer the sandbox works on, which most are.
const rows = computed(() => {
    const postures = [...options]
        .sort((a, b) => (a.value === `full` ? -1 : b.value === `full` ? 1 : 0))
        .map((option) => ({ value: option.value, title: option.label, note: noteOf(option.value) }));
    return preset.value === ``
        ? [
              ...postures,
              {
                  value: ``,
                  title: t(`capabilities.hostAccess.custom`),
                  note: advanced ? t(`capabilities.hostAccess.customNoteBelow`) : t(`capabilities.hostAccess.customNote`),
              },
          ]
        : postures;
});

const pick = (value: string): void => {
    if (value === ``) {
        emit(`custom`);
        return;
    }
    preset.value = value;
};

// One tab stop, the pick; the arrows move it, as in any radio group.
const group = ref<HTMLElement>();
const FORWARD = new Set([`ArrowDown`, `ArrowRight`]);
const BACK = new Set([`ArrowUp`, `ArrowLeft`]);
const step = (event: KeyboardEvent): void => {
    const by = FORWARD.has(event.key) ? 1 : BACK.has(event.key) ? -1 : 0;
    if (by === 0) {
        return;
    }
    event.preventDefault();
    const at = rows.value.findIndex((row) => row.value === preset.value);
    const next = (at + by + rows.value.length) % rows.value.length;
    const row = rows.value[next];
    if (row !== undefined && row.value !== ``) {
        pick(row.value);
        group.value?.querySelectorAll<HTMLButtonElement>(`[role="radio"]`)[next]?.focus();
    }
};
</script>

<template>
    <div class="@container">
        <div
            ref="group"
            role="radiogroup"
            :aria-labelledby="labelledBy"
            class="-mx-2.5 grid grid-cols-1 gap-0.5 @sm:auto-cols-fr @sm:grid-flow-col @sm:gap-x-1"
            @keydown="step"
        >
            <button
                v-for="row in rows"
                :key="row.value"
                type="button"
                role="radio"
                :aria-checked="preset === row.value"
                :tabindex="preset === row.value ? 0 : -1"
                class="ui-row-select flex w-full min-w-0 items-start gap-3 rounded-lg px-2.5 py-2 text-left max-md:py-2.5"
                :class="{ 'ui-row-select-on': preset === row.value }"
                :data-host-posture="row.value || `custom`"
                @click="pick(row.value)"
            >
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="text-sm font-medium text-content">{{ row.title }}</span>
                    <span class="text-xs leading-snug text-muted">{{ row.note }}</span>
                </span>
                <Icon
                    :name="preset === row.value ? `check-circle` : `circle`"
                    class="shrink-0 text-sm"
                    :class="preset === row.value ? `text-accent` : `text-subtle`"
                />
            </button>
        </div>
    </div>
</template>
