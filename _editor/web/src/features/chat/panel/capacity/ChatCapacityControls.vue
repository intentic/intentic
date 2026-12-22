<script setup lang="ts">
import { type Tip, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { formatAge } from "../../../../models/providers/usage/usageStatus";
import { useRemeasure } from "../../accounts/pickerAccounts";
import type { CapacityMark } from "./capacityMark";

// The usage column's own controls: its mark, its age and re-measure, and its fold. They ride the right end of the first
// row the column draws, whichever provider that is, so they cost it no height (2026-12-22: a "Usage left" heading held
// them until then, a row of the board's Finished lane spent on words the bars already say).
const {
    mark,
    measuredAt,
    ageless = false,
    foldable = false,
} = defineProps<{
    mark?: CapacityMark | undefined;
    measuredAt?: number | undefined;
    /** The row it rides already ends in words of its own ("spent · back Mon 11:00"): the age is said on hover instead. */
    ageless?: boolean;
    foldable?: boolean;
}>();
const emit = defineEmits<{ fold: [] }>();
const t = useT();

// One control for age and re-measure: the age itself is the pressable label, so watching it reset is the
// confirmation. Forced past the daemon's one-minute cache, since pressing this means asking about right now; the same
// press as the picker's, so a read either started is still turning here.
const { measuring, remeasure } = useRemeasure();
const remeasureLabel = computed(() =>
    measuredAt === undefined ? t(`chat.pickerAccounts.measurePlanLimits`) : t(`chat.chatCapacityRail.remeasureOldest`, { age: formatAge(measuredAt) }),
);
const ageTip = computed((): Tip | undefined =>
    ageless && measuredAt !== undefined ? { title: t(`chat.chatCapacityRail.lastReadAge`, { age: formatAge(measuredAt) }) } : undefined,
);
// The press keeps its height and gives the row none of it: a taller first row would be the heading's height back.
const press = ui.textButton({ tone: `subtle`, size: `xs` }, `-my-2.5 shrink-0`);
</script>

<template>
    <span class="ml-auto flex shrink-0 items-center" :class="ageless ? `gap-1` : `gap-2 pl-1`">
        <!-- Focusable, so the keyboard opens the same card. -->
        <span
            v-if="mark !== undefined"
            v-tooltip.left="mark.tip"
            tabindex="0"
            class="flex shrink-0 items-center rounded-sm text-2xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
            :class="mark.warns ? `text-warning` : `text-subtle`"
            data-capacity-mark
        >
            <span class="flex items-baseline gap-0.5" aria-hidden="true">
                <Icon :name="mark.warns ? `exclamation-circle` : `info-circle`" class="text-[0.6rem]" />
                <span v-if="mark.count > 0" class="tabular-nums">{{ mark.count }}</span>
            </span>
            <span class="sr-only">{{ mark.spoken }}</span>
        </span>
        <button v-tooltip.left="ageTip" type="button" :class="press" :disabled="measuring" :aria-label="remeasureLabel" @click="remeasure">
            <!-- One baseline line, centred in the press's height: the glyph centres on the age's capitals (utilities.css, "GLYPHS BESIDE WORDS"). -->
            <span class="flex items-baseline gap-[inherit]">
                <Icon name="refresh" class="text-[0.6rem]" :spin="measuring" />
                <span v-if="!ageless && measuredAt !== undefined" class="whitespace-nowrap">{{ formatAge(measuredAt) }}</span>
            </span>
        </button>
        <!-- Back to the one row, while what the column stands under still needs the height. -->
        <button
            v-if="foldable"
            v-tooltip.left="t(`chat.chatCapacityRail.showLess`)"
            type="button"
            :class="press"
            :aria-label="t(`chat.chatCapacityRail.showLess`)"
            aria-expanded="true"
            @click="emit(`fold`)"
        >
            <Icon name="chevron-down" class="text-[0.6rem]" />
        </button>
    </span>
</template>
