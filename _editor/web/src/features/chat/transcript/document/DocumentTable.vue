<!-- A table of a document, which its reader orders by any of its columns. -->
<script setup lang="ts">
import type { DocumentPartOf } from "@intentic/sandbox-contract/text/typed-document";
import { figureNumber, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { isNumeric, nextOrder, orderedRows, type TableOrder } from "./tableOrder";

const { table } = defineProps<{ table: DocumentPartOf<"table"> }>();

const t = useT();
/** How many rows are there before the rest is asked for. */
const FIRST = 50;
const order = ref<TableOrder>();
const isWhole = ref(false);
const columns = computed(() => table.columns.map((column, index) => ({ ...column, isNumeric: isNumeric(table, index) })));
const rows = computed(() => orderedRows(table, order.value));
const shown = computed(() => (isWhole.value ? rows.value : rows.value.slice(0, FIRST)));
const orderOf = (index: number): `ascending` | `descending` | undefined => {
    if (order.value?.column !== index) {
        return undefined;
    }
    return order.value.down ? `descending` : `ascending`;
};
</script>

<template>
    <figure class="flex min-w-0 flex-col gap-1.5">
        <figcaption v-if="table.title !== undefined" class="text-xs font-medium text-content">{{ table.title }}</figcaption>
        <div class="overflow-x-auto">
            <table class="w-full border-collapse text-xs">
                <thead>
                    <tr>
                        <th
                            v-for="(column, index) in columns"
                            :key="index"
                            scope="col"
                            :aria-sort="orderOf(index)"
                            class="border-b border-line px-2 py-1.5 align-bottom font-medium whitespace-nowrap text-muted first:pl-0 last:pr-0"
                            :class="column.isNumeric ? `text-right` : `text-left`"
                        >
                            <button
                                type="button"
                                class="inline-flex cursor-pointer items-center gap-1 hover:text-content"
                                @click="order = nextOrder(table, order, index)"
                            >
                                {{ column.name }}
                                <Icon v-if="orderOf(index)" :name="orderOf(index) === `descending` ? `arrow-down` : `arrow-up`" class="text-2xs" />
                            </button>
                        </th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="(row, nth) in shown" :key="nth" class="border-b border-line-subtle last:border-b-0">
                        <td
                            v-for="(cell, index) in row"
                            :key="index"
                            class="px-2 py-1.5 align-top first:pl-0 last:pr-0"
                            :class="columns[index]?.isNumeric ? `text-right whitespace-nowrap tabular-nums` : `wrap-anywhere`"
                        >
                            <template v-if="typeof cell === `number`">{{ figureNumber(cell) }}{{ columns[index]?.unit }}</template>
                            <template v-else-if="cell !== null">{{ cell }}</template>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
        <button v-if="shown.length < rows.length" type="button" :class="ui.textButton({ size: `xs` }, `self-start`)" @click="isWhole = true">
            {{ t(`chat.documents.allRows`, { count: rows.length }, rows.length) }}
        </button>
    </figure>
</template>
