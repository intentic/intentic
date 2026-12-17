<!-- A non-record line on a <RowGroup>'s surface: an empty-state sentence, a fallback message, or a "show more" line. -->
<script setup lang="ts">
import { computed } from "vue";
import { FACE_SIZES } from "../brand/roleFace.js";
import type { IconName } from "../../icons/iconSets.js";
import Icon from "../primitives/Icon.vue";
import { ROW_BLOCK_PAD, ROW_TIERS, ROW_TOGGLE_GAPS, ROW_TOGGLE_SIZES, ROW_TONES, type RowTone, useRowDensity, useRowFlushInline } from "./row.js";

const { variant = `note`, lead = `icon`, tone = `default` } = defineProps<{
    // `note`: a sentence in the group's padding about what is true now (a warning, a step to take, why a control is
    // held), never what the group is for, which is its header's (i) (row-tiers.mjs refuses a fixed one leading the
    // rows). `empty`: centred "nothing here yet", with room for an empty surface.
    // `action`: a pressable line about the list itself (show older, show fewer). NOT how a list adds one: adding is
    // a filled `<Button size="small" tier="boring">` with a plus in the group's `#actions`, top right, as every list
    // in the app adds (`_tools/checks/button-tiers.mjs`). `block`: arbitrary content (a form, a figure), padded like
    // an open row's drawer; brings no type or colour of its own.
    variant?: `note` | `empty` | `action` | `block`;
    // `block` only, and it must match the `lead` of the rows this block previews, or the preview draws a face at
    // a glyph's size and the row it commits to jumps.
    lead?: `icon` | `face`;
    /** The leading glyph. `action` falls back to `plus`, but name the one that says what the press does; a note draws none unless asked. */
    icon?: IconName;
    /** Tints the glyph, for the note that is a warning rather than a remark. */
    tone?: RowTone;
    /** `action` only: the line's own text, when it is a plain string. The slot wins if both are given. */
    label?: string;
    /** `action` only. */
    disabled?: boolean;
}>();

const emit = defineEmits<{ click: [event: MouseEvent] }>();

// Always the group's tier, with no override: a note is the surface talking about the list it's on, never
// a size of its own.
const tier = useRowDensity(() => undefined);
// In a group with no surface (a dialog's), a note starts where the rows' text does.
const flushInline = useRowFlushInline();

// An empty surface is owed more vertical room than a row: the whole card is this one sentence.
const EMPTY_PAD = { comfortable: `px-4.5 py-7`, compact: `px-4 py-6`, dense: `px-2.5 py-5` } as const;

// Prose at the tier's title size, not its description size: a sentence to read, not an annotation under a name.
const TEXT = { comfortable: `text-sm`, compact: `text-xs`, dense: `text-2xs` } as const;

// The same number <Row> hands its own `#lead`, so a preview and the row it becomes draw the mark identically.
const mark = computed(() => (lead === `face` ? FACE_SIZES.row : ROW_TIERS[tier.value].mark));
</script>

<template>
    <div v-if="variant === `empty`" class="text-center text-muted" :class="[EMPTY_PAD[tier], TEXT[tier], flushInline ? `!px-0` : ``]">
        <slot>{{ label }}</slot>
    </div>

    <!-- `mark` for the same reason <Row> hands it out: a block at the tail of a list often previews the row it's about to add. -->
    <div v-else-if="variant === `block`" :class="[ROW_BLOCK_PAD[tier], flushInline ? `!px-0` : ``]"><slot :mark="mark" /></div>

    <!-- The pressable one; `ui-row-select` is the app's one hover-and-focus treatment for a row you can press. -->
    <button
        v-else-if="variant === `action`"
        type="button"
        class="ui-row-select ui-off group flex w-full cursor-pointer items-baseline text-left"
        :class="[ROW_TIERS[tier].pad, ROW_TOGGLE_GAPS[tier], TEXT[tier]]"
        :disabled="disabled"
        @click="(event: MouseEvent) => emit(`click`, event)"
    >
        <Icon :name="icon ?? `plus`" aria-hidden="true" class="shrink-0" :class="[ROW_TOGGLE_SIZES[tier], ROW_TONES[tone]]" />
        <span class="min-w-0 text-muted transition-colors group-hover:text-content"
            ><slot>{{ label }}</slot></span
        >
    </button>

    <!-- `items-center`, never `mt-0.5` on the glyph: a nudged icon beside a multi-line paragraph aligns to nothing.
         The glyph is the tier's ROW icon, not the toggle's: a note sits in the same column as the rows around it,
         and a smaller glyph started its sentence left of every title under it. -->
    <div v-else class="flex items-center text-muted" :class="[ROW_TIERS[tier].pad, ROW_TIERS[tier].gap, TEXT[tier]]">
        <Icon v-if="icon !== undefined" :name="icon" aria-hidden="true" class="shrink-0" :class="[ROW_TIERS[tier].icon, ROW_TONES[tone]]" />
        <span class="min-w-0"
            ><slot>{{ label }}</slot></span
        >
    </div>
</template>
