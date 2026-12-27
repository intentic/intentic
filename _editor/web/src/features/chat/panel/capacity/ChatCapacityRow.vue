<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import ChatCapacityLane from "./ChatCapacityLane.vue";
import type { CapacityRow } from "./chatCapacity";
import type { RowPress } from "./railPicks";
import { formatAge, formatReset } from "../../../../models/providers/usage/usageStatus";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { useRemeasure } from "../../accounts/pickerAccounts";

// ONE ACCOUNT OF THE CAPACITY RAIL, its name beside its limits rather than over them: until 2026-12-27 a heading per
// provider and a line per account stood between the bars, half of the column's height, which the board's Finished lane
// has to give it. A row lays its cells on the column's own grid (ChatCapacityRail), so every bar and figure lines up.
//
// Beside a chat the reader writes to, a press puts that chat's next turn on it, and A PRESS ON THE ONE IT IS ON READS
// EVERY LIMIT AGAIN: the row says so over its own bars while the pointer or the keyboard is on it, with how old they are.
// It took the place of a refresh button and its age, drawn on the first row whoever's that was. The figures stay read
// under it, and a press that has to wait is never dimmed, since the account it draws is as full or as spent as ever.
const { row, provider, providerLabel, lead, spoken, press, heldUntil } = defineProps<{
    row: CapacityRow;
    provider: AgentProvider;
    providerLabel: string;
    // The first of its provider's rows, which wears the provider's mark and name; the ones under it are the account's alone.
    lead: boolean;
    spoken: string;
    // Undefined where there is no chat to pick for: the row is then a reading alone.
    press?: RowPress | undefined;
    // The provider takes no reading of this account before then (epoch seconds), so a press can't move its figures.
    heldUntil?: number | undefined;
    // It can't run: its name steps back, and what it waits on is in the warning ink.
    out?: boolean;
}>();
const emit = defineEmits<{ pick: [] }>();
const t = useT();

const { measuring, remeasure } = useRemeasure();
const refreshes = computed(() => row.mine && press !== undefined);
const refreshSays = computed(() =>
    heldUntil === undefined ? t(`ui.action.refresh`) : t(`chat.chatCapacityRail.heldUntil`, { when: formatReset(heldUntil) }),
);
const age = computed(() => (heldUntil === undefined && row.measuredAt !== undefined ? formatAge(row.measuredAt) : undefined));

// What a press has just done is on the bars themselves, so the row keeps its words to itself after one (the account just
// picked, the figures just read) until it is come to anew.
const pointed = ref(false);
const said = ref(false);
const point = (on: boolean): void => {
    pointed.value = on;
    said.value = false;
};
const onFocus = (event: FocusEvent): void => {
    if (event.target instanceof Element && event.target.matches(`:focus-visible`)) {
        point(true);
    }
};
watch([() => row.mine, measuring], ([mine, busy], [wasMine, wasBusy]) => {
    if ((mine && !wasMine) || (wasBusy && !busy)) {
        said.value = pointed.value;
    }
});
const covered = computed(() => refreshes.value && (measuring.value || (pointed.value && !said.value)));

const hint = computed(() => press?.locked ?? press?.note);
// Named before the row's own sentence: beside no heading, the row is all that says whose limits these are.
const sentence = computed(() => [providerLabel, spoken, hint.value, refreshes.value ? refreshSays.value : undefined].filter((part) => part !== undefined).join(` · `));
const control = computed(() =>
    press === undefined
        ? {}
        : {
              type: `button`,
              "aria-label": sentence.value,
              "aria-current": row.mine ? (`true` as const) : undefined,
              "aria-disabled": press.locked === undefined ? undefined : (`true` as const),
              "aria-busy": refreshes.value && measuring.value ? (`true` as const) : undefined,
          },
);
// The press leaves the caret where it was, in the message or in the open picker's search: who pays is chosen in passing.
const keepCaret = (event: MouseEvent): void => {
    if (press !== undefined) {
        event.preventDefault();
    }
};
const onPress = (): void => {
    if (refreshes.value) {
        void remeasure();
    } else if (press !== undefined && press.locked === undefined) {
        emit(`pick`);
    }
};

// How many of the row's lines its first cell stands beside: with the account under the provider's name, at least two. On a
// narrow column the account has a line of its own over the bars instead, and the first cell is the mark alone.
const lines = computed(() => {
    const drawn = Math.max(1, row.lanes.length);
    return { "--beside": Math.max(drawn, lead && row.label !== undefined ? 2 : 1), "--under": drawn + (row.label === undefined ? 0 : 1) };
});
</script>

<template>
    <!-- Its gap is the column's, said again for a row fading out of it, which has no column to take one from (capacityFold.ts). -->
    <!-- `data-account-pick` is what the composer's picker knows the row by, so it stays open and follows the press (ChatPane.vue). -->
    <component
        :is="press === undefined ? `div` : `button`"
        v-tooltip.left="hint"
        class="relative col-span-full -mx-1.5 grid grid-cols-subgrid items-center gap-x-1.5 rounded-lg px-1.5 py-0.5 text-left"
        :class="{ 'ui-row-select-on': row.mine, 'ui-row-select': press !== undefined && press.locked === undefined }"
        :data-mine="row.mine || undefined"
        :data-account-pick="press === undefined ? undefined : ``"
        v-bind="control"
        @mousedown="keepCaret"
        @click="onPress"
        @pointerenter="point(true)"
        @pointerleave="point(false)"
        @focus="onFocus"
        @blur="point(false)"
    >
        <!-- The drawn row is decoration, the sentence below is the content (same split as UsageMeter): a bar means nothing to a screen reader. -->
        <span
            class="flex min-w-0 flex-col self-start [grid-row:1/span_var(--under)] @2xs:pr-1.5 @2xs:[grid-row:1/span_var(--beside)]"
            :style="lines"
            aria-hidden="true"
        >
            <span v-if="lead" class="flex h-4 min-w-0 items-center gap-1.5 text-2xs">
                <ProviderLogo :provider="provider" class="shrink-0" :class="out ? `text-subtle` : `text-muted`" />
                <span data-select-title class="hidden min-w-0 truncate font-medium @2xs:block" :class="out ? `text-subtle` : `text-content`">{{ providerLabel }}</span>
                <span class="hidden @2xs:contents"><slot name="badge" /></span>
            </span>
            <span v-if="row.label !== undefined" class="hidden min-w-0 truncate pl-4.25 text-3xs leading-4 text-muted @2xs:block">{{ row.label }}</span>
        </span>
        <span v-if="row.label !== undefined" class="col-span-4 flex min-w-0 items-center gap-1.5 text-3xs leading-4 text-muted @2xs:hidden" aria-hidden="true">
            <span class="min-w-0 truncate">{{ row.label }}</span>
            <slot name="badge" />
        </span>

        <ChatCapacityLane v-for="lane in row.lanes" :key="lane.id" :lane="lane" :row="row" :covered="covered" />
        <!-- With no bars a narrow column names the provider here: not every one has a mark a reader knows it by. -->
        <span
            v-if="row.lanes.length === 0"
            class="col-span-4 flex min-w-0 items-center gap-1.5 text-3xs leading-4 transition-opacity motion-reduce:transition-none"
            :class="{ 'opacity-0': covered }"
            aria-hidden="true"
        >
            <span v-if="lead && row.label === undefined" class="min-w-0 truncate text-muted @2xs:hidden">{{ providerLabel }}</span>
            <span class="ml-auto min-w-0 truncate" :class="out ? `text-warning` : `text-subtle`">{{ row.note }}</span>
        </span>

        <!-- Out of the grid's flow, over the label and the bar of every lane (a note's whole line, where there is none). -->
        <span
            v-if="refreshes"
            class="pointer-events-none absolute inset-0 flex min-w-0 items-center gap-1 text-3xs leading-4 whitespace-nowrap text-muted transition-opacity motion-reduce:transition-none"
            :class="[covered ? `opacity-100` : `opacity-0`, row.lanes.length === 0 ? `[grid-column:2/-1] justify-end pr-1.5` : `[grid-column:2/4]`, { 'pt-4 @2xs:pt-0': row.label !== undefined }]"
            aria-hidden="true"
            data-row-refresh
        >
            <Icon v-if="heldUntil === undefined" name="refresh" class="shrink-0 text-[0.6rem]" :spin="measuring" />
            <span class="min-w-0 truncate">{{ refreshSays }}<span v-if="age !== undefined" class="hidden text-subtle @2xs:inline">&nbsp;· {{ age }}</span></span>
        </span>
        <span class="sr-only">{{ sentence }}</span>
    </component>
</template>
