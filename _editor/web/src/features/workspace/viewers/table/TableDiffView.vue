<script setup lang="ts">
import { useLoaded } from "@intentic/extension-api";
import { Await, diffMark, formatCount, toneTint, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import type { Sheet } from "../../../../models/workspace/viewers/delimitedSheet";
import { type CellDiff, foldUnchangedRows, MAX_ROWS, type RowDiff, type SheetDiff } from "./tableDiff";
import { diffTables } from "./tableDiffClient";

// Two versions of tabular data drawn as one grid per sheet: a changed cell shows what it was and what it became, a
// row or a sheet added or dropped wears its mark whole, long unchanged stretches fold to a line. What a spreadsheet's
// rendered text and a csv read as instead of a line diff.

const { before, after } = defineProps<{ before: readonly Sheet[]; after: readonly Sheet[] }>();
// How many rows differ across every sheet, for a host that states it in its own bar.
const emit = defineEmits<{ changed: [number] }>();

const t = useT();

// Undefined while a large pair's diff is in the worker; a superseded pair's answer is dropped, never drawn.
const sheets = shallowRef<readonly SheetDiff[] | undefined>();
watch(
    () => [before, after] as const,
    ([from, to], _previous, onCleanup) => {
        const answer = diffTables({ before: from, after: to });
        if (Array.isArray(answer)) {
            sheets.value = answer;
            return;
        }
        let current = true;
        onCleanup(() => (current = false));
        sheets.value = undefined;
        void answer.then((diff) => {
            if (current) {
                sheets.value = diff;
            }
        });
    },
    { immediate: true },
);
const compared = useLoaded(() => ({ data: sheets.value, error: undefined, fetching: sheets.value === undefined, wanted: true }));
const changed = computed(() => sheets.value?.reduce((sum, sheet) => sum + sheet.changedRows, 0));
watch(
    changed,
    (count) => {
        if (count !== undefined) {
            emit(`changed`, count);
        }
    },
    { immediate: true },
);

// Folds the reader has opened, keyed by sheet and the index of the first row they hide; a new diff starts folded.
const opened = ref<ReadonlySet<string>>(new Set());
const open = (sheet: string, at: number): void => {
    opened.value = new Set([...opened.value, `${sheet}:${at}`]);
};
const runsOf = (sheet: SheetDiff) => foldUnchangedRows(sheet.rows);

// Whether a side was cut before diffing; the count the reader sees is then of the start of the sheet only.
const cut = computed(() => [...before, ...after].some((sheet) => sheet.rows.length > MAX_ROWS));

const ROW_CLASS: Record<RowDiff["kind"], string> = {
    same: ``,
    changed: toneTint(`warning`, `soft`),
    added: toneTint(`success`, `strong`),
    removed: toneTint(`danger`, `strong`),
};
const MARK_CLASS: Record<RowDiff["kind"], string> = {
    same: `border-l-2 border-transparent`,
    changed: diffMark(`changed`, `rule`),
    added: diffMark(`added`, `rule`),
    removed: diffMark(`removed`, `rule`),
};
const sheetBadge = (kind: SheetDiff["kind"]): string | undefined =>
    kind === `added` ? t(`workspace.tableDiffView.newSheet`) : kind === `removed` ? t(`workspace.tableDiffView.sheetRemoved`) : undefined;

// A cell's one text where it has one; a changed cell is drawn as both by the template.
const plain = (cell: CellDiff): string => cell.after ?? cell.before ?? ``;
</script>

<template>
    <div class="ui-softscroll h-full min-h-0 overflow-auto px-4 py-3">
        <p v-if="cut" class="mb-3 text-2xs text-warning">
            {{ t(`workspace.tableDiffView.longTableOnlyFirstRows`, { rows: formatCount(MAX_ROWS) }) }}
        </p>
        <!-- The next comparison's wait is drawn as every sheet of this one was. -->
        <Await :of="compared" imprint="workspace.tableDiff" :label="t(`workspace.tableDiffView.comparing`)">
            <template #fallback>
                <!-- A sheet as the comparison draws one: its name and count over its bordered rows, each led by its line number. -->
                <div role="status" aria-busy="true" :aria-label="t(`workspace.tableDiffView.comparing`)">
                    <div class="mb-1.5 flex items-center gap-2 text-sm" aria-hidden="true">
                        <span class="flex h-[1lh] items-center"><span class="skeleton block h-3 w-24" /></span>
                        <span class="skeleton block h-2 w-16" />
                    </div>
                    <div class="flex flex-col rounded-md border border-line text-xs" aria-hidden="true">
                        <span v-for="row in 8" :key="row" class="flex items-center gap-4 border-line/60 px-2 py-0.5 not-first:border-t">
                            <span class="flex h-[1lh] w-4 shrink-0 items-center justify-end"><span class="skeleton block h-2 w-2.5" /></span>
                            <span v-for="cell in 4" :key="cell" class="skeleton block h-2 flex-1" />
                        </span>
                    </div>
                </div>
            </template>
            <template #default="{ data: diff }">
                <p v-if="diff.length === 0" class="text-2xs text-subtle">
                    {{ t(`workspace.tableDiffView.neitherVersionHoldsTable`) }}
                </p>
                <template v-else>
                    <section v-for="sheet of diff" :key="sheet.name" class="mb-6 last:mb-0">
                        <header class="mb-1.5 flex items-baseline gap-2">
                            <h3 class="text-sm font-semibold text-content" :class="sheet.kind === `removed` ? `line-through text-muted` : ``">
                                {{ sheet.name }}
                            </h3>
                            <span v-if="sheetBadge(sheet.kind)" class="text-2xs" :class="sheet.kind === `added` ? `text-success` : `text-danger`">{{
                                sheetBadge(sheet.kind)
                            }}</span>
                            <span v-else-if="sheet.kind === `changed`" class="text-2xs tabular-nums text-muted">
                                {{ t(`workspace.words.rowsChanged`, { count: sheet.changedRows }, sheet.changedRows) }}
                            </span>
                            <span v-else class="text-2xs text-subtle">{{ t(`workspace.tableDiffView.unchanged`) }}</span>
                        </header>
                        <p v-if="sheet.rows.length === 0" class="text-2xs text-subtle">{{ t(`workspace.tableDiffView.emptySheet`) }}</p>
                        <div v-else class="overflow-x-auto rounded-md border border-line">
                            <table class="w-max min-w-full border-collapse text-xs">
                                <tbody>
                                    <template v-for="(run, index) of runsOf(sheet)" :key="index">
                                        <!-- A fold spans the whole width: one line for the rows it stands for, opened in place. -->
                                        <template v-if="run.kind === `fold`">
                                            <template v-if="opened.has(`${sheet.name}:${run.at}`)">
                                                <tr
                                                    v-for="row of sheet.rows.slice(run.at, run.at + run.count)"
                                                    :key="`${row.beforeLine}-${row.afterLine}`"
                                                    class="text-muted"
                                                >
                                                    <td
                                                        class="border-l-2 border-transparent px-1.5 py-0.5 text-right tabular-nums text-2xs text-subtle"
                                                    >
                                                        {{ row.afterLine ?? row.beforeLine }}
                                                    </td>
                                                    <td
                                                        v-for="(cell, column) of row.cells"
                                                        :key="column"
                                                        class="border-t border-line/60 px-2 py-0.5 whitespace-pre-wrap"
                                                    >
                                                        {{ plain(cell) }}
                                                    </td>
                                                </tr>
                                            </template>
                                            <tr v-else>
                                                <td :colspan="sheet.columns + 1" class="border-t border-line/60 px-2 py-0.5">
                                                    <button
                                                        type="button"
                                                        :class="ui.textButton({ tone: `subtle`, size: `xs` }, `italic`)"
                                                        @click="open(sheet.name, run.at)"
                                                    >
                                                        {{ t(`workspace.tableDiffView.unchangedRows`, { count: run.count }, run.count) }}
                                                    </button>
                                                </td>
                                            </tr>
                                        </template>
                                        <!-- Row 0 is the header wherever the source has one: drawn bold, still diffed like any row. -->
                                        <tr
                                            v-else
                                            :class="[
                                                ROW_CLASS[run.row.kind],
                                                run.row.kind === `same` ? `text-muted` : `text-content`,
                                                index === 0 ? `font-semibold` : ``,
                                            ]"
                                        >
                                            <!-- The row's number in the new version, or the old one's struck through when it is gone; the mark on the margin says which. -->
                                            <td class="px-1.5 py-0.5 text-right tabular-nums text-2xs text-subtle" :class="MARK_CLASS[run.row.kind]">
                                                <del v-if="run.row.kind === `removed`" :class="diffMark(`removed`)">{{ run.row.beforeLine }}</del>
                                                <template v-else>{{ run.row.afterLine }}</template>
                                            </td>
                                            <td
                                                v-for="(cell, column) of run.row.cells"
                                                :key="column"
                                                class="border-t border-line/60 px-2 py-0.5 whitespace-pre-wrap align-top"
                                            >
                                                <template v-if="cell.kind === `changed`">
                                                    <del :class="diffMark(`removed`)">{{ cell.before }}</del>
                                                    <span class="mx-1 text-subtle">→</span>
                                                    <ins :class="diffMark(`added`, `inline`, `text-content`)">{{ cell.after }}</ins>
                                                </template>
                                                <ins v-else-if="cell.kind === `added` && run.row.kind === `changed`" :class="diffMark(`added`)">{{
                                                    cell.after
                                                }}</ins>
                                                <del v-else-if="cell.kind === `removed` && run.row.kind === `changed`" :class="diffMark(`removed`)">{{
                                                    cell.before
                                                }}</del>
                                                <del v-else-if="run.row.kind === `removed`" :class="diffMark(`removed`)">{{ plain(cell) }}</del>
                                                <template v-else>{{ plain(cell) }}</template>
                                            </td>
                                            <!-- Pads a short row so the grid's right edge stays straight. -->
                                            <td
                                                v-for="pad of Math.max(0, sheet.columns - run.row.cells.length)"
                                                :key="`pad-${pad}`"
                                                class="border-t border-line/60"
                                            ></td>
                                        </tr>
                                    </template>
                                </tbody>
                            </table>
                        </div>
                    </section>
                </template>
            </template>
        </Await>
    </div>
</template>
