<script setup lang="ts">
import { useDevice } from "@intentic/extension-ui";
import { computed, ref, watch } from "vue";
import type { SheetCell, SheetRows } from "./sheetProtocol";

/* A sheet's values as one table, for a workbook (SheetViewer) and for delimited text (the workspace's csv view). The header
   stays in sight; on a phone, which shows two or three columns of a sheet at once, so does the first column, or the
   numbers scrolled to belong to nobody. */

// `textual`: every cell is text (a csv), so a number is told by its look rather than its type.
const { rows, textual = false } = defineProps<{ rows: SheetRows; textual?: boolean }>();

const { coarse } = useDevice();

// A spreadsheet's first row is its header far more often than not, and the rest of the grid is ragged: a row
// is only as long as its last filled cell, so the column count has to come from the widest row rather than
// from the first one, or the tail of a wider row would have nowhere to render.
const columnCount = computed(() => rows.reduce((widest, row) => Math.max(widest, row.length), 0));
const header = computed(() => rows[0]);

// Rows are drawn a few screens at a time as the reader gets to them: thousands at once are seconds of layout on a phone.
const STEP = 200;
const drawn = ref(STEP);
const body = computed(() => rows.slice(1, 1 + drawn.value));
const scroller = ref<HTMLElement>();
const onScroll = (): void => {
    const pane = scroller.value;
    if (pane !== undefined && drawn.value < rows.length - 1 && pane.scrollHeight - pane.scrollTop - pane.clientHeight < pane.clientHeight * 2) {
        drawn.value += STEP;
    }
};
watch(columnCount, () => {
    drawn.value = STEP;
});

const numeric = (value: SheetCell | undefined): boolean =>
    typeof value === `number` || (textual && typeof value === `string` && /^-?\d[\d\s.,]*%?$/.test(value));
</script>

<template>
    <div v-if="columnCount === 0" class="flex h-full items-center justify-center text-sm text-muted"><slot name="empty"></slot></div>
    <div v-else ref="scroller" class="sheet ui-softscroll h-full overflow-auto" :class="coarse ? `sheet-touch` : `p-4`" @scroll.passive="onScroll">
        <table>
            <thead v-if="header !== undefined">
                <tr>
                    <th
                        v-for="column in columnCount"
                        :key="column"
                        scope="col"
                        :class="{ numeric: numeric(rows[1]?.[column - 1] ?? header[column - 1]) }"
                    >
                        {{ header[column - 1] }}
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="(row, index) in body" :key="index">
                    <td v-for="column in columnCount" :key="column" :class="{ numeric: numeric(row[column - 1]) }">{{ row[column - 1] }}</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
/* Borders of its own rather than collapsed ones, which a cell held in place while the rest scrolls leaves behind. */
.sheet table {
    border-collapse: separate;
    border-spacing: 0;
    border-left: 1px solid var(--color-line);
    border-top: 1px solid var(--color-line);
    font-size: 0.8125rem;
}
.sheet td,
.sheet th {
    border-right: 1px solid var(--color-line);
    border-bottom: 1px solid var(--color-line);
    padding: 0.3rem 0.55rem;
    text-align: left;
    white-space: nowrap;
}
/* Numbers read as a column when they share an edge; text does not. */
.sheet td.numeric,
.sheet th.numeric {
    text-align: right;
    font-variant-numeric: tabular-nums;
}
.sheet th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--color-card);
    font-weight: 600;
}
.sheet-touch table {
    width: max-content;
    min-width: 100%;
    border-left: 0;
    border-top: 0;
    font-size: 0.875rem;
}
.sheet-touch td,
.sheet-touch th {
    max-width: 14rem;
    padding: 0.55rem 0.7rem;
    vertical-align: top;
    white-space: normal;
    overflow-wrap: break-word;
}
.sheet-touch td {
    background: var(--color-canvas);
}
.sheet-touch tr > :first-child {
    position: sticky;
    left: 0;
    max-width: 8rem;
    border-right-color: var(--color-line-strong);
}
.sheet-touch th:first-child {
    z-index: 2;
}
</style>
