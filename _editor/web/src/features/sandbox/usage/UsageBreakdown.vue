<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { modelPinKey, parsePinned } from "@intentic/sandbox-contract/models/model-pins";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { Button, Card, formatCompact, formatPercent, Section, SegmentedControl, useRemembered } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { seriesColor } from "@intentic/ui/series";
import { computed, ref, watch } from "vue";
import { useAgents } from "../../../models/fleet/useAgents";
import { coreRoles } from "../../../models/jobs/modelRoles";
import { roleLabel } from "../../../models/jobs/jobWords";
import { useModelRoles } from "../../../models/jobs/useModelRoles";
import { providerAccounts } from "../../../models/providers/providerAccounts";
import { modelLabelFor, providerGroup, providerGroupLabel } from "../../../models/providers/providerCatalog";
import { formatMeasure, jobKeyOf, jobLabelOf, providerColor, type UsageMeasure } from "./usageChart";
import { type BreakdownDimension, type BreakdownEntry, breakdownOf, perTurn } from "./usageInsights";

// Where the window's measure went, one ranked list with the dimension picked above it, rather than a card per
// dimension: the same question (what took the most) asked four ways reads best as one place that answers it. Each
// entry says its share of the whole, and on a wide pane its turns and what one turn of it came to, the column that
// tells a dear model from a busy one. An agent's entry narrows the whole tab to that agent.

const t = useT();

const { current, measure } = defineProps<{ current: readonly UsageRollupRow[]; measure: UsageMeasure }>();
const emit = defineEmits<{ agent: [id: string] }>();

const dimension = useRemembered<BreakdownDimension>(`usage.breakdown`, `model`, `look`, [`model`, `agent`, `job`, `account`]);
const dimensions = computed(() => [
    { label: t(`sandbox.usageBreakdown.model`), value: `model` as const },
    { label: t(`sandbox.usageBreakdown.agent`), value: `agent` as const },
    { label: t(`sandbox.usageBreakdown.job`), value: `job` as const },
    { label: t(`sandbox.usageBreakdown.account`), value: `account` as const },
]);

const { fleet } = useAgents();
const agentTitle = (id: string): string => fleet.value.find((agent) => agent.id === id)?.title ?? `${id.slice(0, 8)}…`;
// A job in the Jobs page's words, by the list that page reads; one no longer served (its extension removed) by its id.
// Speech is no job: what speaks and hears is chosen under Voice, and only what it cost is filed here (endpoints/connected/request-spend.ts).
const { roles } = useModelRoles();
const jobName = (id: string): string => {
    if (id === `speech`) {
        return t(`sandbox.usageBreakdown.jobs.speech`);
    }
    if (id === `dictation`) {
        return t(`sandbox.usageBreakdown.jobs.dictation`);
    }
    const role = (roles.value ?? coreRoles()).find((entry) => entry.id === id);
    return role === undefined ? id : roleLabel(role);
};
// An account by what it is called here, falling back to its id once it is disconnected.
const accountKey = (row: UsageRollupRow): string | undefined => (row.account === undefined ? undefined : JSON.stringify([row.provider, row.account]));
const accountLabel = (key: string): string => {
    // SAFETY: a key here is only ever accountKey's, the JSON of a provider and an account id.
    const [provider, id] = JSON.parse(key) as [AgentProvider, string];
    return providerAccounts.value[provider]?.find((account) => account.id === id)?.label ?? id;
};

// How a dimension files rows: the key a row files under, the key's label, and the name of the rows with no value for it.
type DimensionReading = readonly [keyOf: (row: UsageRollupRow) => string | undefined, labelOf: (key: string) => string, unattributed: string];
const DIMENSIONS = {
    // Keyed by provider and model together: an id, and its label, belong to the provider that vends it.
    model: () => [
        (row) => (row.model === undefined ? undefined : modelPinKey({ provider: row.provider, model: row.model })),
        (key) => {
            const choice = parsePinned(key)!;
            return shortModelLabel(modelLabelFor(choice.provider, choice.model));
        },
        t(`sandbox.sandboxUsage.providerDefault`),
    ],
    agent: () => [(row) => row.conversationId, agentTitle, t(`sandbox.sandboxUsage.mainTree`)],
    job: () => [jobKeyOf, (key) => jobLabelOf(key, jobName), t(`sandbox.sandboxUsage.chatsAndOtherWork`)],
    account: () => [accountKey, accountLabel, t(`sandbox.usageBreakdown.plainKey`)],
} satisfies Record<BreakdownDimension, () => DimensionReading>;

const entries = computed((): BreakdownEntry[] => {
    const [keyOf, labelOf, unattributed] = DIMENSIONS[dimension.value]();
    return breakdownOf(current, keyOf, labelOf, unattributed, providerGroup, measure);
});

// Enough to read the head and the knee; the rest one press away, never folded into a bar nobody can open.
const SHOWN = 8;
const expanded = ref(false);
watch(dimension, () => {
    expanded.value = false;
});
const shown = computed(() => (expanded.value ? entries.value : entries.value.slice(0, SHOWN)));
const leader = computed(() => entries.value[0]?.value ?? 0);

// The provider behind an entry, as its bar's colour and its line's small print; a mix of providers is achromatic.
const colourOf = (entry: BreakdownEntry): string => (entry.providers.length === 1 ? providerColor(entry.providers[0]!) : seriesColor(`neutral`));
const providerNote = (entry: BreakdownEntry): string | undefined =>
    dimension.value === `model` || dimension.value === `account` ? entry.providers.map(providerGroupLabel).join(`, `) : undefined;
const pressable = (entry: BreakdownEntry): boolean => dimension.value === `agent` && entry.key !== undefined;
const press = (entry: BreakdownEntry): void => {
    if (pressable(entry)) {
        emit(`agent`, entry.key!);
    }
};
const turnFigure = (entry: BreakdownEntry): string => {
    const value = perTurn(entry.totals, measure);
    return value === undefined ? `—` : formatMeasure(value, measure);
};
</script>

<template>
    <Section :label="t(`sandbox.usageBreakdown.whereItWent`)">
        <template #actions>
            <SegmentedControl v-model="dimension" :options="dimensions" size="xs" wrap />
        </template>

        <Card class="@container">
            <p v-if="entries.length === 0" class="py-2 text-xs text-subtle">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
            <template v-else>
                <!-- Column names only where there are columns to name: a narrow pane has the figure and its share alone. -->
                <div class="hidden grid-cols-[minmax(0,1fr)_4.5rem_5rem_5.5rem_3rem] gap-x-4 pb-2 text-2xs text-subtle @2xl:grid">
                    <span />
                    <span class="text-right">{{ t(`sandbox.usageBreakdown.turns`) }}</span>
                    <span class="text-right">{{ t(`sandbox.usageBreakdown.perTurn`) }}</span>
                    <span class="text-right">{{ measure === `cost` ? t(`sandbox.usageBreakdown.cost`) : t(`sandbox.usageBreakdown.tokens`) }}</span>
                    <span class="text-right">{{ t(`sandbox.usageBreakdown.share`) }}</span>
                </div>
                <ul class="-mx-2 flex flex-col">
                    <li v-for="(entry, index) in shown" :key="`${dimension}:${entry.key ?? ``}`">
                        <component
                            :is="pressable(entry) ? `button` : `div`"
                            :type="pressable(entry) ? `button` : undefined"
                            class="grid w-full grid-cols-[minmax(0,1fr)_auto_2.5rem] items-center gap-x-3 rounded-md px-2 py-2 text-left @2xl:grid-cols-[minmax(0,1fr)_4.5rem_5rem_5.5rem_3rem] @2xl:gap-x-4"
                            :class="pressable(entry) ? `cursor-pointer hover:bg-overlay` : ``"
                            v-tooltip.top="pressable(entry) ? t(`sandbox.usageBreakdown.focusAgent`) : undefined"
                            @click="press(entry)"
                        >
                            <span class="flex min-w-0 flex-col gap-1.5">
                                <span class="flex min-w-0 items-baseline gap-2 text-xs pointer-coarse:flex-wrap pointer-coarse:gap-y-0">
                                    <span class="truncate-hover min-w-0" :class="entry.key === undefined ? `italic text-muted` : `text-content`">{{
                                        entry.label
                                    }}</span>
                                    <span v-if="providerNote(entry) !== undefined" class="shrink-0 truncate text-2xs text-subtle">{{
                                        providerNote(entry)
                                    }}</span>
                                </span>
                                <!-- Scaled to the leader, so the top entry fills its track and the rest read against it. -->
                                <!-- allow(drawn-roles): a bar of a chart, in its series' colour, against the leader and not a limit -->
                                <span class="block h-1.5 overflow-hidden rounded-full bg-content/6">
                                    <span
                                        class="ui-grow-x block h-full rounded-full"
                                        :style="{
                                            width: `${leader === 0 ? 0 : (entry.value / leader) * 100}%`,
                                            background: colourOf(entry),
                                            '--ui-grow-i': index,
                                        }"
                                    />
                                </span>
                            </span>
                            <span class="hidden text-right text-xs tabular-nums text-muted @2xl:block">{{ formatCompact(entry.totals.turns) }}</span>
                            <span class="hidden text-right text-xs tabular-nums text-muted @2xl:block">{{ turnFigure(entry) }}</span>
                            <span class="text-right text-xs tabular-nums text-content">
                                {{ measure === `cost` && !entry.totals.costKnown ? `≥ ` : `` }}{{ formatMeasure(entry.value, measure) }}
                            </span>
                            <span class="text-right text-2xs tabular-nums text-subtle">{{ formatPercent(entry.share, 0) }}</span>
                        </component>
                    </li>
                </ul>
                <div v-if="entries.length > SHOWN" class="pt-2">
                    <Button
                        size="small"
                        tier="quiet"
                        :label="expanded ? t(`sandbox.usageBreakdown.showFewer`) : t(`sandbox.usageBreakdown.showAll`, { count: entries.length })"
                        @click="expanded = !expanded"
                    />
                </div>
            </template>
        </Card>
    </Section>
</template>
