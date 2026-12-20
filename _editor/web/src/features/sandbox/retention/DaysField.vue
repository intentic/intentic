<!-- One period on Keeping: a box of days and its unit after it. Every row of the page draws its period with this, the
     audit trail's included (AuditKeeping.vue), so the boxes stand in one column whichever group they are in. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { commitCount } from "../agent-settings/models/numberInputs";
import { UNIT } from "./retentionRows";

const {
    days,
    min,
    max,
    label,
    forever = true,
    disabled = false,
} = defineProps<{
    days: number;
    min: number;
    max: number;
    /** The row's title, for a screen reader: the box has no label of its own. */
    label: string;
    /** Whether zero keeps it forever; the audit trail's period is never zero. */
    forever?: boolean;
    disabled?: boolean;
}>();
const emit = defineEmits<{ commit: [days: number] }>();

const t = useT();

// An emptied or odd field clamps to the schema's bounds, and the box shows what was kept, so it never holds a number the
// save would refuse.
const commit = (event: Event): void => commitCount(event, days, { min, max }, (next) => emit(`commit`, next));
</script>

<template>
    <span class="flex items-center gap-2">
        <input
            type="number"
            inputmode="numeric"
            :min="min"
            :max="max"
            :aria-label="label"
            :class="ui.input({ size: `sm` }, 'w-20 text-right tabular-nums')"
            :value="days"
            :disabled="disabled"
            @change="commit"
        />
        <!-- One width whatever it says, so every box above and below starts at the same x. -->
        <span :class="UNIT">{{ forever && days === 0 ? t(`sandbox.retention.forever`) : t(`sandbox.retention.days`) }}</span>
    </span>
</template>
