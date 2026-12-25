<!-- Spend's one filter row, scoping everything under it: the range first, the control every reader reaches for, then cost
     or tokens, the providers the ledger has seen, the agent a link narrowed it to, and asking again. Drawn by the part
     itself (UsageSpend.vue) and, inert, by the wait for the part's code (UsageSpendOutline.vue): the same row in both. -->
<script setup lang="ts">
import { SegmentedControl, ui, vAction } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { localZone, sameClock, UTC } from "@intentic/sandbox-contract/time";
import { computed } from "vue";
import { rangePresets, type RangePreset, type UsageMeasure } from "./usageChart";

const { providerOptions, reading = false, agent = undefined, busy = false, refresh } = defineProps<{
    /** Every provider the ledger has seen, after "all": offered once there are two to tell apart. */
    providerOptions: readonly { readonly label: string; readonly value: string }[];
    /** The ledger has not answered yet, so which providers it names is not known: their pick waits as a block. */
    reading?: boolean;
    /** The title of the agent the part is narrowed to, if it is. */
    agent?: string;
    /** The ledger is being read again. */
    busy?: boolean;
    /** Reads the ledger again; the press holds until it settles. */
    refresh: () => unknown;
}>();
const preset = defineModel<RangePreset>("preset", { required: true });
const measure = defineModel<UsageMeasure>("measure", { required: true });
const provider = defineModel<string>("provider", { required: true });
const emit = defineEmits<{ clearAgent: [] }>();

const t = useT();
const measures = computed(() => [
    { label: t(`sandbox.sandboxUsage.cost`), value: `cost` as const },
    { label: t(`sandbox.sandboxUsage.tokens`), value: `tokens` as const },
]);
// Whether this reader's own midnight is UTC's. For them the label below would be noise; for everyone else it is the
// difference between "today" meaning what they think and it quietly meaning a window they never chose.
const dayBoundaryDiffers = computed(() => !sameClock(UTC, localZone()));
</script>

<template>
    <!-- On a phone the range and the refresh are the first line, what is counted the second, and the note on days the last. -->
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 max-md:gap-x-3">
        <SegmentedControl v-model="preset" :options="rangePresets()" wrap />
        <!-- These days are UTC days, at both ends: the daemon stamps every row in UTC so that last month's totals
             cannot change when somebody moves a setting. Said out loud only to a reader whose own midnight is a
             different moment, for whom "today" here is not the today they mean. -->
        <span
            v-if="dayBoundaryDiffers"
            class="text-2xs text-subtle max-md:order-2"
            v-tooltip.top="{
                title: t(`sandbox.sandboxUsage.midnightUtc`),
                rows: [{ label: t(`sandbox.sandboxUsage.yourZone`), value: localZone() }],
            }"
        >
            {{ t(`sandbox.sandboxUsage.utcDays`) }}
        </span>
        <span class="h-4 w-px bg-line max-md:hidden" />
        <SegmentedControl v-model="measure" class="max-md:order-1" :options="measures" size="xs" />
        <SegmentedControl v-if="providerOptions.length > 2" v-model="provider" class="max-md:order-1" :options="providerOptions" size="xs" wrap />
        <span v-else-if="reading" class="skeleton block h-6 w-52 rounded-lg max-md:order-1" aria-hidden="true" />
        <button v-if="agent !== undefined" type="button" class="ui-chip max-w-full max-md:order-1" @click="emit(`clearAgent`)">
            <Icon name="sliders-h" class="shrink-0" />
            <span class="min-w-0 break-words whitespace-normal text-left">{{ agent }}</span>
            <Icon name="times" class="shrink-0" />
        </button>
        <button
            type="button"
            :class="ui.iconButton('ml-auto')"
            :aria-label="t(`ui.action.refresh`)"
            v-tooltip.top="t(`ui.action.refresh`)"
            :disabled="busy"
            v-action="() => refresh()"
        >
            <Icon name="refresh" class="text-sm" :spin="busy" />
        </button>
    </div>
</template>
