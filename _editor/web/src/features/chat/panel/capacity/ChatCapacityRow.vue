<script setup lang="ts">
import { computed } from "vue";
import ChatCapacityLane from "./ChatCapacityLane.vue";
import type { CapacityRow } from "./chatCapacity";
import type { RowPress } from "./railPicks";

// One account of the capacity rail: its name over a lane per allowance, and, beside a chat the reader writes to, a press
// that puts that chat's next turn on it. The row is the figures first: a press that has to wait is never dimmed, since the
// account it draws is as full or as spent as ever; it only stops answering the pointer, and says why on hover.
const { row, providerLabel, spoken, press } = defineProps<{
    row: CapacityRow;
    // Named before the row's own sentence when the row is a control: tabbed to, it has no heading read above it.
    providerLabel: string;
    spoken: string;
    // Undefined where there is no chat to pick for: the row is then a reading alone.
    press?: RowPress | undefined;
}>();
const emit = defineEmits<{ pick: [] }>();

const hint = computed(() => press?.locked ?? press?.note);
const control = computed(() =>
    press === undefined
        ? {}
        : {
              type: `button`,
              "aria-label": [providerLabel, spoken, hint.value].filter((part) => part !== undefined).join(` · `),
              "aria-current": row.mine ? (`true` as const) : undefined,
              "aria-disabled": press.locked === undefined ? undefined : (`true` as const),
          },
);
// The press leaves the caret where it was, in the message or in the open picker's search: who pays is chosen in passing.
const keepCaret = (event: MouseEvent): void => {
    if (press !== undefined) {
        event.preventDefault();
    }
};
const onPress = (): void => {
    if (press !== undefined && press.locked === undefined) {
        emit(`pick`);
    }
};
</script>

<template>
    <!-- `data-account-pick` is what the composer's picker knows the row by, so it stays open and follows the press (ChatPane.vue). -->
    <component
        :is="press === undefined ? `div` : `button`"
        v-tooltip.left="hint"
        class="-mx-1.5 -my-1 flex flex-col gap-1 rounded-lg px-2.5 py-1 text-left"
        :class="{ 'ui-row-select-on': row.mine, 'ui-row-select': press !== undefined && press.locked === undefined && !row.mine }"
        :data-mine="row.mine || undefined"
        :data-account-pick="press === undefined ? undefined : ``"
        v-bind="control"
        @mousedown="keepCaret"
        @click="onPress"
    >
        <!-- Drawn row is decoration, the sentence below is the content (same split as UsageMeter): a bar means nothing to a screen reader. -->
        <!-- The bar keeps a floor and the figure column gives first: a long reset ("za 4 godz. 59 min") once took every
             pixel but the bars' own, leaving slivers no one could read. -->
        <span class="grid grid-cols-[auto_minmax(2.5rem,1fr)_minmax(0,auto)] items-center gap-x-2 gap-y-1" aria-hidden="true">
            <span v-if="row.label !== undefined" data-select-title class="col-span-3 min-w-0 truncate text-2xs text-muted">{{ row.label }}</span>

            <ChatCapacityLane v-for="lane in row.lanes" :key="lane.id" :lane="lane" :row="row" />

            <span v-if="row.lanes.length === 0" class="col-span-3 text-2xs text-subtle">
                {{ row.note }}
            </span>
        </span>
        <span class="sr-only">{{ spoken }}</span>
    </component>
</template>
