<script setup lang="ts">
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { Card, formatCompact, formatMoney, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { modelLabelFor, providerDisplayLabel, providerGroup } from "../../../models/providers/providerCatalog";
import { type DayWindow, providerColor, usageCsv } from "./usageChart";

// The rows every figure above is summed from, for the reader who distrusts one: shut until asked for, and exported
// exactly as filtered. How a doubted number gets reconciled, and what discharges the palette's low-contrast fills.

const t = useT();

const { current, window, agentTitle } = defineProps<{
    current: readonly UsageRollupRow[];
    window: DayWindow;
    agentTitle: (id: string) => string;
}>();

const open = ref(false);
const LIMIT = 200;
// Newest first: a table is opened to check something recent.
const rows = computed(() => current.toSorted((left, right) => right.day.localeCompare(left.day)));
const turns = computed(() => current.reduce((sum, row) => sum + row.turns, 0));

const exportCsv = (): void => {
    const blob = new Blob([usageCsv(rows.value)], { type: `text/csv;charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement(`a`);
    anchor.href = url;
    anchor.download = `usage-${window.from ?? `all`}-to-${window.to}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
};
</script>

<template>
    <Card>
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <button
                type="button"
                class="flex min-w-0 cursor-pointer flex-wrap items-center gap-1.5 text-sm text-content"
                :aria-expanded="open"
                @click="open = !open"
            >
                <Icon :name="open ? `chevron-down` : `chevron-right`" class="text-muted" />
                {{ t(`sandbox.sandboxUsage.showTable`) }}
                <span class="text-2xs text-subtle">{{
                    t(`sandbox.sandboxUsage.rowsTurns`, { count: rows.length, turns: formatCompact(turns) })
                }}</span>
            </button>
            <button type="button" :class="ui.textButton({ size: `xs` })" :disabled="rows.length === 0" @click="exportCsv">
                <Icon name="download" />{{ t(`sandbox.sandboxUsage.exportCsv`) }}
            </button>
        </div>

        <div v-if="open" class="mt-3 overflow-x-auto">
            <table class="w-full text-2xs">
                <thead class="text-left text-subtle">
                    <tr class="border-b border-line-subtle">
                        <th class="py-1.5 pr-3 font-medium">{{ t(`sandbox.sandboxUsage.day`) }}</th>
                        <th class="py-1.5 pr-3 font-medium">{{ t(`sandbox.words.provider`) }}</th>
                        <th class="py-1.5 pr-3 font-medium">{{ t(`shared.model`) }}</th>
                        <th class="py-1.5 pr-3 font-medium">{{ t(`shared.agent`) }}</th>
                        <th class="py-1.5 pr-3 text-right font-medium">{{ t(`sandbox.sandboxUsage.turns`) }}</th>
                        <th class="py-1.5 pr-3 text-right font-medium">{{ t(`sandbox.sandboxUsage.in`) }}</th>
                        <th class="py-1.5 pr-3 text-right font-medium">{{ t(`sandbox.sandboxUsage.out`) }}</th>
                        <th class="py-1.5 pr-3 text-right font-medium">{{ t(`sandbox.sandboxUsage.cached`) }}</th>
                        <th class="py-1.5 text-right font-medium">{{ t(`sandbox.sandboxUsage.cost`) }}</th>
                    </tr>
                </thead>
                <tbody class="tabular-nums text-muted">
                    <tr v-for="(row, index) in rows.slice(0, LIMIT)" :key="index" class="border-b border-line/50">
                        <td class="py-1.5 pr-3 whitespace-nowrap">{{ row.day }}</td>
                        <!-- Swatches identify chart series; names identify billing cards. -->
                        <td class="py-1.5 pr-3">
                            <span class="flex items-center gap-1.5">
                                <span class="size-2 shrink-0 rounded-2xs" :style="{ background: providerColor(providerGroup(row.provider)) }" />
                                {{ providerDisplayLabel(row.provider) }}
                            </span>
                        </td>
                        <td class="py-1.5 pr-3">{{ row.model === undefined ? `—` : modelLabelFor(row.provider, row.model) }}</td>
                        <td class="max-w-40 truncate py-1.5 pr-3">
                            {{ row.conversationId === undefined ? t(`sandbox.sandboxUsage.mainTree`) : agentTitle(row.conversationId) }}
                        </td>
                        <td class="py-1.5 pr-3 text-right">{{ row.turns }}</td>
                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.inputTokens) }}</td>
                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.outputTokens) }}</td>
                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.cacheReadTokens) }}</td>
                        <td class="py-1.5 text-right text-content">{{ row.costKnown === false ? `≥ ` : `` }}{{ formatMoney(row.costUsd) }}</td>
                    </tr>
                </tbody>
            </table>
            <!-- Never silently truncate a money table: say what was cut, and where the rest is. -->
            <p v-if="rows.length > LIMIT" class="mt-2 text-2xs text-subtle">
                {{ t(`sandbox.sandboxUsage.showingMostRecentRows`, { table_limit: LIMIT, count: rows.length }) }}
            </p>
        </div>
    </Card>
</template>
