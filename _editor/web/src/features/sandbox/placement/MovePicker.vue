<script setup lang="ts">
import { BrandMark, type Cross, ResponsiveOverlay, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { machineMark } from "../../../models/sandbox/devices/deviceRows";
import { type MoveTarget, takes } from "../../../models/sandbox/devices/placement/devicePlacement";

// "MOVE TO…", THE DRAG'S KEYBOARD AND TOUCH TWIN (2026-12-09): every other computer as a row, under its OS's mark, with the
// verdict a column says at its top while a card is dragged over it (devicePlacement.ts `moveTargets`), in that verdict's tone.
// A computer the sandbox cannot go to stays in the list, unpressable, saying why: a list that only held the ones that
// fit would leave the reader asking where the others went. Picking one stages the move, as a drop does; nothing moves
// until the strip's "Move it". The board opens it from a card; a machine's page and the Overview open it from their own;
// the board's "Move all to…" from a column, with each computer's room for all of them (evacuation.ts).

const t = useT();

const {
    anchor,
    name,
    header,
    targets,
    cross = `end`,
} = defineProps<{
    anchor: HTMLElement | undefined;
    /** The sandbox being moved, for the sheet's title on a phone. */
    name: string;
    /** The title in place of "Move <name> to…", for "Move all to…" (EvacuateStrip.vue). */
    header?: string | undefined;
    targets: readonly MoveTarget[];
    /** Which edge of the anchor the panel lines up with: a card's or a ⋯'s arrow sits at its right, a value starts at its left. */
    cross?: Cross;
}>();

const open = defineModel<boolean>({ required: true });
const title = computed(() => header ?? t(`sandbox.placement.moveName`, { name }));
const emit = defineEmits<{ pick: [target: MoveTarget] }>();

const pick = (target: MoveTarget): void => {
    if (!takes(target.verdict)) {
        return;
    }
    open.value = false;
    emit(`pick`, target);
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="title" side="bottom" :cross="cross" panel-class="w-72 p-1">
        <div class="flex flex-col gap-0.5" role="menu" :aria-label="title">
            <button
                v-for="target in targets"
                :key="target.key"
                type="button"
                role="menuitem"
                class="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors"
                :class="takes(target.verdict) ? `cursor-pointer hover:bg-content/5` : `cursor-default`"
                :aria-disabled="!takes(target.verdict)"
                @click="pick(target)"
            >
                <BrandMark :size="24" :name="target.label" :icon="machineMark(target.machine).icon" :tint="machineMark(target.machine).tint" :idle="!takes(target.verdict)" />
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm" :class="takes(target.verdict) ? `text-content` : `text-muted`">{{ target.label }}</span>
                    <span class="truncate text-xs" :class="toneInk(target.verdict.tone)">{{ target.verdict.words }}</span>
                </span>
            </button>
            <p v-if="targets.length === 0" class="px-2 py-1.5 text-xs text-muted">{{ t(`sandbox.placement.nowhere`) }}</p>
        </div>
    </ResponsiveOverlay>
</template>
