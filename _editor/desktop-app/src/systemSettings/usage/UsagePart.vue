<script setup lang="ts">
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { linesOf, type Measure, type UsageRow } from "../../device/intenticOs/usage/usageMeasures";
import type { Whole } from "../../device/intenticOs/usage/usageSums";
import UsageFacts from "./UsageFacts.vue";
import { factsOfPart, nameOfPart, nameOfProgram, saidAmount } from "./usageWords";

// WHAT IS KNOWN OF ONE LINE OF THE LIST: its other figures, then what it is made of: the parts it stands for, or for a
// single part the programs that ran in it. A browser's pages are a count and the heaviest: which page that is, the browser
// tells nobody.

const t = useT();
const { row, measure, whole, usage, drained } = defineProps<{ row: UsageRow; measure: Measure; whole: Whole; usage: IntenticOsUsage; drained: number }>();

const isParts = computed(() => row.parts.length > 1);
/** The measure the list is about has a column of its own where the two every table has do not say it. */
const own = computed(() => (isParts.value && measure !== `processor` && measure !== `memory` ? measure : undefined));

const FIRST = 8;
const all = ref(false);
const lines = computed(() => linesOf(row, usage, measure));
const shown = computed(() => (all.value || lines.value.length <= FIRST + 1 ? lines.value : lines.value.slice(0, FIRST)));
const nameOf = (line: (typeof lines.value)[number]): string =>
    isParts.value ? nameOfPart(t, line.name) : nameOfProgram(t, line.name, line.count ?? 1);

// Nothing at all is a gap in the column rather than a figure to read.
const said = (of: Measure, amount: number): string => (amount === 0 ? `` : saidAmount(of, amount, whole, drained));

const pages = computed(() => (row.family === `browser` ? (usage.tabs ?? []).filter(({ kind }) => kind === `page`) : []));
const heaviest = computed(() => pages.value.reduce((most, page) => (measure === `memory` ? page.memory > most.memory : page.cpuMs > most.cpuMs) ? page : most, pages.value[0]!));
</script>

<template>
    <p v-if="row.family === `unexplained`" class="text-xs text-muted">
        {{ measure === `battery` ? t(`desktop.os.usage.restOfBatteryIs`) : t(`desktop.os.usage.unexplainedIs`) }}
    </p>
    <div v-else class="flex flex-col gap-3">
        <UsageFacts columns :facts="factsOfPart(t, row.sum, whole, measure)" />
        <p v-if="pages.length > 0" class="text-xs" data-pages>
            {{ t(`desktop.os.usage.pages`, { count: pages.length }, pages.length) }}
            <span class="text-muted">{{
                t(`desktop.os.usage.heaviestPage`, {
                    percent: saidAmount(`processor`, heaviest.cpuMs, whole, 0),
                    size: saidAmount(`memory`, heaviest.memory, whole, 0),
                })
            }}</span>
        </p>
        <table v-if="lines.length > 0" class="w-full border-collapse text-xs tabular-nums">
            <thead>
                <tr class="text-2xs text-muted">
                    <th scope="col" class="pb-1 text-left font-normal">{{ isParts ? t(`desktop.os.usage.parts`) : t(`desktop.os.usage.programs`) }}</th>
                    <th v-if="own" scope="col" class="w-16 pb-1 @md:w-20 text-right font-normal">{{ t(`desktop.os.usage.measure.${own}`) }}</th>
                    <th scope="col" class="w-16 pb-1 @md:w-20 text-right font-normal">{{ t(`desktop.os.usage.measure.processor`) }}</th>
                    <th scope="col" class="w-16 pb-1 @md:w-20 text-right font-normal">{{ t(`desktop.os.usage.measure.memory`) }}</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="line in shown" :key="line.name">
                    <th scope="row" class="max-w-0 truncate py-0.5 pr-3 text-left font-normal">{{ nameOf(line) }}</th>
                    <td v-if="own" class="py-0.5 text-right">{{ said(own, line.amount) }}</td>
                    <td class="py-0.5 text-right">{{ said(`processor`, line.cpuMs) }}</td>
                    <td class="py-0.5 text-right">{{ said(`memory`, line.memory) }}</td>
                </tr>
            </tbody>
        </table>
        <button v-if="shown.length < lines.length" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)" @click="all = true">
            {{ t(`desktop.os.usage.more`, { count: lines.length - shown.length }, lines.length - shown.length) }}
        </button>
    </div>
</template>
