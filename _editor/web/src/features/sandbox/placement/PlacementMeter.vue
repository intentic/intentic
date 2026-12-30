<script setup lang="ts">
import { toneInk } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type Capacity, meterShares } from "../../../models/sandbox/devices/placement/devicePlacement";

// ONE COMPUTER'S ROOM AS A BAR, WITH A MOVE LAID ON IT. At rest it is what is used against the whole, the kit's muted
// meter (Meter.vue) drawn in three parts so a move can be seen before it is made: what arrives, lit in the accent (in
// danger past the end), and what leaves the source, hatched. The figure beside the name follows the bar, so the number
// read is the one after the move. A computer that never said its size reads "not reported", never an empty bar.

const t = useT();

const {
    label,
    capacity,
    incoming = 0,
    leaving = 0,
} = defineProps<{
    label: string;
    capacity: Capacity | undefined;
    incoming?: number;
    leaving?: number;
}>();

const shares = computed(() => (capacity === undefined ? undefined : meterShares(capacity, { incoming, leaving })));
const changed = computed(() => incoming > 0 || leaving > 0);
const after = computed(() => (capacity === undefined ? 0 : capacity.usedBytes - Math.min(leaving, capacity.usedBytes) + incoming));
// Nearly full at rest turns amber: the one state worth noticing before anything is dragged.
const full = computed(() => shares.value !== undefined && !changed.value && shares.value.kept >= 0.9);
const width = (share: number) => ({ width: `${(share * 100).toFixed(2)}%` });
const spoken = computed(() =>
    capacity === undefined ? undefined : t(`sandbox.placement.usedOf`, { used: formatBinaryBytes(after.value), total: formatBinaryBytes(capacity.totalBytes) }),
);
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1">
        <div class="flex min-w-0 items-baseline justify-between gap-2 text-xs">
            <span class="shrink-0 text-muted">{{ label }}</span>
            <span v-if="capacity === undefined" class="truncate text-subtle">{{ t(`sandbox.placement.notReported`) }}</span>
            <span v-else class="min-w-0 truncate tabular-nums text-muted">
                <span :class="shares?.over ? toneInk(`danger`) : changed ? `font-medium text-content` : `text-content`">{{ formatBinaryBytes(after) }}</span>
                {{ t(`sandbox.placement.ofTotal`, { total: formatBinaryBytes(capacity.totalBytes) }) }}
            </span>
        </div>
        <!-- allow(drawn-roles): a meter in parts, what a move adds and takes laid on it -->
        <div
            v-if="shares"
            class="flex h-1.5 overflow-hidden rounded-full bg-content/10"
            role="meter"
            :aria-label="label"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="Math.round((shares.kept + shares.incoming) * 100)"
            :aria-valuetext="spoken"
        >
            <span class="h-full shrink-0 transition-[width] duration-300" :class="full ? `bg-warning` : `bg-content/35`" :style="width(shares.kept)" />
            <span v-if="shares.leaving > 0" class="leaving h-full shrink-0" :style="width(shares.leaving)" />
            <span v-if="shares.incoming > 0" class="h-full shrink-0" :class="shares.over ? `bg-danger` : `bg-primary-600`" :style="width(shares.incoming)" />
        </div>
    </div>
</template>

<style scoped>
/* What leaves the source, hatched in the kept part's own ink: a pattern has no utility spelling worth reading. */
.leaving {
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--color-content) 40%, transparent) 0 2px, transparent 2px 5px);
}
</style>
