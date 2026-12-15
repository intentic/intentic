<script setup lang="ts">
import { BrandMark, Icon, toneDot, toneFill, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { machineMark, machineVerdict } from "../../../models/sandbox/devices/deviceRows";
import { type MeterChange, type MoveVerdict, type PlacementColumn, takes } from "../../../models/sandbox/devices/placement/devicePlacement";
import PlacementMeter from "./PlacementMeter.vue";

// ONE COMPUTER AS A COLUMN OF THE PLACEMENT BOARD, read top to bottom as a move is weighed: WHICH computer (its OS's
// mark with the board's state dot, its name), WHAT IT OFFERS that a sandbox might move for (its GPU, whether it stays on
// at night), HOW MUCH ROOM (memory and disk, each against the whole), then WHAT RUNS ON IT, the cards. While a card is
// in the air every column says its verdict at its top, in the verdict's tone, and its meters show the room after the
// move. No plate of its own: the cards are the plates, and a column is the space they stand in, outlined only while a
// card can be dropped on it, as the agents board's lanes are.

const t = useT();

const {
    column,
    readAt,
    verdict,
    over = false,
    memory = {},
    disk = {},
    note,
    evacuable = false,
    evacuating = false,
} = defineProps<{
    column: PlacementColumn;
    readAt: number;
    /** What this column says about the card being weighed (dragged or staged); absent at rest. */
    verdict?: MoveVerdict | undefined;
    /** The dragged card is over this column. */
    over?: boolean;
    memory?: MeterChange;
    disk?: MeterChange;
    /** A hint about the whole computer, said once here rather than on each card (devicePlacement.ts `nightHint`). */
    note?: string | undefined;
    /** Offers "Move all to…" (evacuation.ts `evacuable`), held while its sandboxes are already on their way. */
    evacuable?: boolean;
    evacuating?: boolean;
}>();

const emit = defineEmits<{ moveAll: [anchor: HTMLElement] }>();
const moveAll = (event: MouseEvent): void => {
    if (event.currentTarget instanceof HTMLElement) {
        emit(`moveAll`, event.currentTarget);
    }
};

const mark = computed(() => machineMark(column.machine));
const state = computed(() => machineVerdict(column.machine, readAt));
// What a sandbox would move here for, and nothing a reader would not move for: no "no GPU", no CPU count.
const facts = computed(() =>
    [
        ...(column.gpus ?? []),
        column.power === `always-on` ? t(`sandbox.placement.alwaysOn`) : column.power === `sleeps` ? t(`sandbox.placement.sleeps`) : undefined,
    ].filter((part): part is string => part !== undefined),
);
const accepts = computed(() => verdict !== undefined && takes(verdict));
const frame = computed(() => {
    if (verdict === undefined || verdict.kind === `same`) {
        return `ring-1 ring-transparent`;
    }
    if (over && accepts.value) {
        return `bg-primary-600/5 ring-2 ring-primary-500/60`;
    }
    return accepts.value ? `ring-1 ring-line-strong` : `ring-1 ring-line`;
});
</script>

<template>
    <section
        :data-placement-column="column.key"
        class="flex min-w-0 flex-col gap-3 rounded-xl p-3 transition-[box-shadow,background-color]"
        :class="frame"
        :aria-label="column.label"
    >
        <header class="flex min-w-0 items-start gap-2.5">
            <span v-tooltip.top="state.word" class="relative shrink-0">
                <BrandMark :size="32" :name="column.label" :icon="mark.icon" :tint="mark.tint" />
                <span :class="toneDot(state.variant, `absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-canvas`)" aria-hidden="true"></span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-base font-semibold leading-6 text-content">{{ column.label }}</span>
                <span v-if="facts.length > 0" class="truncate text-xs text-muted">{{ facts.join(` · `) }}</span>
                <span class="sr-only">{{ state.word }}</span>
            </div>
            <!-- Every sandbox off this computer, before a reinstall or retiring it: repeated on every column, so quiet. -->
            <button
                v-if="evacuable"
                type="button"
                :class="ui.textButton({ tone: `quiet` }, `shrink-0`)"
                :disabled="evacuating"
                aria-haspopup="menu"
                @click="moveAll"
            >
                {{ t(`sandbox.placement.evacuate.moveAllTo`) }}
            </button>
        </header>

        <!-- The verdict, while a card is weighed: one line in its tone, in the place every column keeps it. -->
        <p v-if="verdict" :class="toneFill(verdict.tone, `soft`, `rounded-lg px-2.5 py-1.5 text-xs font-medium`)" role="status">
            <span :class="verdict.kind === `same` ? `text-muted` : toneInk(verdict.tone)">{{ verdict.words }}</span>
        </p>

        <div class="flex flex-col gap-2">
            <PlacementMeter :label="t(`sandbox.placement.memoryLabel`)" :capacity="column.memory" :incoming="memory.incoming" :leaving="memory.leaving" />
            <PlacementMeter :label="t(`sandbox.placement.diskLabel`)" :capacity="column.disk" :incoming="disk.incoming" :leaving="disk.leaving" />
        </div>

        <div class="flex min-h-16 flex-col gap-2 transition-opacity" :class="verdict !== undefined && verdict.kind === `cannot` ? `opacity-60` : ``">
            <slot />
            <p v-if="column.runners > 0" class="px-1 text-xs text-subtle">{{ t(`sandbox.placement.runners`, { count: column.runners }, column.runners) }}</p>
            <!-- At the foot, so the meters stay level across the row. -->
            <p v-if="note" class="flex items-start gap-1.5 px-1 text-xs text-subtle">
                <Icon name="moon" class="shrink-0 text-2xs" aria-hidden="true" />{{ note }}
            </p>
        </div>
    </section>
</template>
