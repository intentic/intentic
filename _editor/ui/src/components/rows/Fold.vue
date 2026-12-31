<!-- WHAT OPENS AND SHUTS IN PLACE, and the one way it does: a head to press, a chevron that turns, and rows its edge uncovers
     and covers again (../../motion/listFold.ts). Until 2026-12-31 every group, card and list on the board drew its own press
     over a `v-if`, so some moved and some snapped; a fold on the board is one of these now, by a check (_tools/checks/folds.mjs).

     The rows are the default slot's: the host draws what is open now, and a row it draws either way stays where it is seen.
     The head is the `#head` slot, inside the press; a fold whose press is not a line over its rows (words cut short, "3 more"
     at a list's foot) leaves it out and binds `press` from the default slot to a button of its own, with a <FoldMark> where it has a chevron.
     The class and attributes land on the plate around it, which may wear padding and paint. -->
<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { type TooltipValue, vTooltip } from "../../lib/tooltip.js";
import { FOLD_ROWS, useListFold } from "../../motion/listFold.js";
import FoldMark from "./FoldMark.vue";

const {
    folds = true,
    mark = `end`,
    head = ``,
    body = `flex flex-col`,
    tip,
    drawn,
} = defineProps<{
    /** Whether there is anything to fold: without, the head is only drawn. */
    folds?: boolean;
    /** Where the chevron stands on the head's line. */
    mark?: `lead` | `end`;
    /** The press's own look: its padding, type and wash. */
    head?: string;
    /** How the rows are laid out. */
    body?: string;
    tip?: TooltipValue;
    /** How many rows it is given, where that changes without it opening or shutting ("20 more"). */
    drawn?: number;
}>();
const open = defineModel<boolean>("open", { default: false });
defineSlots<{ head?: (props: { open: boolean }) => unknown; default?: (props: { open: boolean; press: typeof press.value }) => unknown }>();

const box = ref<HTMLElement>();
const rows = useId();
useListFold(box, { open: () => open.value, drawn: () => drawn });

const press = computed(() => ({
    type: `button` as const,
    "aria-expanded": open.value,
    "aria-controls": rows,
    onClick: (): void => {
        open.value = !open.value;
    },
}));
</script>

<template>
    <div class="flex min-w-0 flex-col">
        <div ref="box" class="relative flex min-w-0 flex-col">
            <button v-if="$slots[`head`] && folds" v-bind="press" v-tooltip.top="tip" class="group/fold flex w-full min-w-0 items-center text-left" :class="head">
                <FoldMark v-if="mark === `lead`" :open="open" class="text-xs" />
                <slot name="head" :open="open" />
                <FoldMark v-if="mark === `end`" :open="open" class="ml-auto text-2xs text-subtle group-hover/fold:text-content" />
            </button>
            <slot v-else name="head" :open="open" />
            <div :id="rows" :class="body" v-bind="{ [FOLD_ROWS]: `` }"><slot :open="open" :press="press" /></div>
        </div>
    </div>
</template>
