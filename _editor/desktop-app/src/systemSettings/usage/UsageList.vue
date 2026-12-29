<script setup lang="ts">
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { AppBrand, DisclosureRow, Meter, RowNote, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { Measure, UsageRow } from "../../device/intenticOs/usage/usageMeasures";
import type { Whole } from "../../device/intenticOs/usage/usageSums";
import UsagePart from "./UsagePart.vue";
import { iconOfRow, nameOfRow, saidAmount } from "./usageWords";

// WHO USED IT, heaviest first, each with a bar against the heaviest and what it came to. A row opens into what is known of
// it, one at a time, and while it is open the curve above draws it too. What belongs to no part has the last line, and the
// first where it is more than should be: the lines and it are always the whole.

const t = useT();
const { rows, measure, whole, usage, drained, isStray } = defineProps<{
    rows: readonly UsageRow[];
    measure: Measure;
    whole: Whole;
    usage: IntenticOsUsage;
    /** All the battery gave, in joules. */
    drained: number;
    /** More of it belongs to no part than should. */
    isStray: boolean;
}>();
/** The row that is open, by its key. */
const open = defineModel<string | undefined>("open", { required: true });

const FIRST = 7;
const all = ref(false);
const named = computed(() => rows.filter((row) => row.family !== `unexplained`));
// One more line than fits is that line, not a press for it.
const isFolded = computed(() => !all.value && named.value.length > FIRST + 1);
const shown = computed(() => {
    const first = isFolded.value ? named.value.slice(0, FIRST) : named.value;
    const nobodys = rows.filter((row) => row.family === `unexplained`);
    return isStray ? [...nobodys, ...first] : [...first, ...nobodys];
});
const lastNamed = computed(() => shown.value.findLast((row) => row.family !== `unexplained`)?.key);
const isAnyNamed = computed(() => rows.some((row) => row.family === `sandbox`));
</script>

<template>
    <template v-for="row in shown" :key="row.key">
        <DisclosureRow
            body="drawer"
            one-line
            :open="open === row.key"
            :title="nameOfRow(t, row, measure, isAnyNamed)"
            :data-row-key="row.key"
            @update:open="(isOpen) => (open = isOpen ? row.key : undefined)"
        >
            <template #lead="{ mark, iconClass }">
                <!-- One column for marks of every width, so the names start in one place. -->
                <span class="flex w-6 shrink-0 items-center justify-center" aria-hidden="true">
                    <SandboxLogo v-if="row.family === `sandbox`" :size="mark" :name="row.name" plated />
                    <AppBrand v-else-if="row.family === `app`" shape="mark" :class="iconClass" />
                    <Icon
                        v-else
                        :name="iconOfRow(row.family, measure)"
                        :class="[iconClass, row.family === `unexplained` && isStray ? `text-warning` : `text-muted`]"
                    />
                </span>
            </template>
            <template #meta>
                <Meter
                    :value="row.bar"
                    :held="row.held"
                    :tone="row.family === `unexplained` ? (isStray ? `warning` : `muted`) : `accent`"
                    class="hidden w-32 @md:block"
                />
                <span class="text-right @md:w-16 text-xs text-content">{{ saidAmount(measure, row.amount, whole, drained) }}</span>
            </template>
            <template #below>
                <UsagePart :row="row" :measure="measure" :whole="whole" :usage="usage" :drained="drained" />
            </template>
        </DisclosureRow>
        <RowNote v-if="isFolded && row.key === lastNamed" variant="action" icon="chevron-down" @click="all = true">
            {{ t(`desktop.os.usage.more`, { count: named.length - FIRST }, named.length - FIRST) }}
        </RowNote>
    </template>
</template>
