<script setup lang="ts">
import {
    Await,
    BarChart,
    Card,
    formatCompact,
    formatMoney,
    formatPercent,
    Notice,
    type NoticeModel,
    NoticeStack,
    Section,
    SegmentedControl,
    timeAgo,
    ui,
    vAction,
} from "@intentic/ui";
import { modelPinKey, parsePinned } from "@intentic/sandbox-contract/models/model-pins";
import { localZone, sameClock, UTC } from "@intentic/sandbox-contract/time";
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAgents } from "../../../models/fleet/useAgents";
import { coreRoles } from "../../../models/jobs/modelRoles";
import { useModelRoles } from "../../../models/jobs/useModelRoles";
import { roleLabel } from "../../../models/jobs/jobWords";
import { modelLabelFor, providerDisplayLabel, providerGroup, providerGroupLabel } from "../../../models/providers/providerCatalog";
import { useSavings } from "./useSavings";
import { useUsage } from "./useUsage";
import PlanLimitsPanel from "./PlanLimitsPanel.vue";
import PlanLimitsSkeleton from "./PlanLimitsSkeleton.vue";
import SandboxHoursCard from "./SandboxHoursCard.vue";
import { compositionOf } from "./savingsChart";
import SavingsCard from "./SavingsCard.vue";
import SavingsStackBar from "./SavingsStackBar.vue";
import UsageColumnChart from "./UsageColumnChart.vue";
import UsageSparkline from "./UsageSparkline.vue";
import {
    cacheHitRate,
    deltaPercent,
    formatDelta,
    inWindow,
    jobKeyOf,
    jobLabelOf,
    previousWindow,
    providersIn,
    rangePresets,
    type RangePreset,
    rankByCost,
    providerColor,
    rankedBars,
    sessionCostsOf,
    sparkPoints,
    todayUtc,
    totalsOf,
    totalTokens,
    usageCsv,
    usageSeries,
    windowFor,
} from "./usageChart";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// The Usage tab answers four separate questions, kept visually distinct:
//   - whether this sandbox's awake time costs hours, and how many are left (SandboxHoursCard: hosted machines only)
//   - what has this sandbox cost (the never-pruned spend ledger, scoped by the filter row)
//   - how much of your plan is left (account-wide, provider-reported, unaffected by the filters, no dollar figure)
//   - what the token-reduction settings were worth over this window (its own section, needs a period to mean anything)
// Cost and tokens stay separate tiles, never one chart with two y-axes: unrelated scales.

const t = useT();

const route = useRoute();
const router = useRouter();
const { rows, loaded, isFetching, refetch } = useUsage();
const unread = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`sandbox.sandboxUsage.couldntReadSandboxsUsage`), detail });
const usageNotice = computed(() => {
    const read = loaded.value;
    return read.state === `ready` && read.refreshError !== undefined ? unread(read.refreshError) : undefined;
});
const { fleet } = useAgents();

// filters: one row, above everything, scoping everything

const preset = ref<RangePreset>(`30d`);
const providerFilter = ref<string>(`all`);
// Set by the deep link from an agent card (Usage with `?agent=<id>`): the whole screen narrows to one agent.
const agentFilter = computed<string | undefined>(() => (typeof route.query[`agent`] === `string` ? route.query[`agent`] : undefined));
const clearAgentFilter = (): void => {
    void router.replace(here(page.sandboxSettings(`usage`)));
};

// Today in UTC: the ledger's own calendar, so the window bounds and the rows' days can't disagree.
const today = computed(() => todayUtc());
// Whether this reader's own midnight is UTC's. For them the label below would be noise; for everyone else it is the
// difference between "today" meaning what they think and it quietly meaning a window they never chose.
const dayBoundaryDiffers = computed(() => !sameClock(UTC, localZone()));
const window = computed(() => windowFor(preset.value, today.value));

const scoped = computed(() =>
    rows.value.filter(
        (row) =>
            (providerFilter.value === `all` || providerGroup(row.provider) === providerFilter.value) &&
            (agentFilter.value === undefined || row.conversationId === agentFilter.value),
    ),
);
const current = computed(() => inWindow(scoped.value, window.value));
const previous = computed(() => {
    const before = previousWindow(window.value);
    return before === undefined ? undefined : inWindow(scoped.value, before);
});

// Lists every provider the ledger has ever seen, not just this window, so options don't appear or vanish as the
// range changes. Folded by `providerGroup` so every locally-run model is one pill, however many deleted cards still own
// an id.
const providerOptions = computed(() => [
    { label: t(`shared.allProviders`), value: `all` },
    ...providersIn(rows.value, providerGroup).map((provider) => ({ label: providerGroupLabel(provider), value: provider })),
]);

// the figures

const totals = computed(() => totalsOf(current.value));
const sessionCosts = computed(() => sessionCostsOf(current.value));
const cacheRate = computed(() => cacheHitRate(totals.value));
const previousTotals = computed(() => (previous.value === undefined ? undefined : totalsOf(previous.value)));

const seriesProviders = computed(() => providersIn(current.value, providerGroup));
const series = computed(() => usageSeries(current.value, window.value, seriesProviders.value, providerGroup));

const spendDelta = computed(() => deltaPercent(totals.value.costUsd, previousTotals.value?.costUsd));
const turnsDelta = computed(() => deltaPercent(totals.value.turns, previousTotals.value?.turns));
const tokensDelta = computed(() => deltaPercent(totalTokens(totals.value), previousTotals.value && totalTokens(previousTotals.value)));

// Signed and arrowed, never colour alone; up is `warning` (costs money), `danger` stays for real breakage.
const deltaTone = (delta: number | undefined): string =>
    delta === undefined ? `text-subtle` : delta > 0 ? `text-warning` : delta < 0 ? `text-success` : `text-subtle`;
const deltaArrow = (delta: number | undefined): string => (delta === undefined || delta === 0 ? `` : delta > 0 ? `↑` : `↓`);
const comparedTo = computed(() =>
    preset.value === `all`
        ? undefined
        : t(`sandbox.sandboxUsage.vsPrevious`, {
              range:
                  rangePresets()
                      .find((entry) => entry.value === preset.value)
                      ?.label.toLowerCase() ?? ``,
          }),
);

// Only counting tiles: a rate would plot 0% on idle days (reads as broken); spend already has its own chart.
const turnPoints = computed(() => sparkPoints(series.value.map((bucket) => bucket.totals.turns)));
const tokenPoints = computed(() => sparkPoints(series.value.map((bucket) => totalTokens(bucket.totals))));

// Keyed by provider and model together: an id, and its label, belong to the provider that vends it.
const byModel = computed(() =>
    rankByCost(
        current.value,
        (row) => (row.model === undefined ? undefined : modelPinKey({ provider: row.provider, model: row.model })),
        (key) => {
            const choice = parsePinned(key)!;
            return modelLabelFor(choice.provider, choice.model);
        },
        t(`sandbox.sandboxUsage.providerDefault`),
        providerGroup,
    ),
);
const agentTitle = (id: string): string => fleet.value.find((agent) => agent.id === id)?.title ?? `${id.slice(0, 8)}…`;
const byAgent = computed(() => rankByCost(current.value, (row) => row.conversationId, agentTitle, t(`sandbox.sandboxUsage.mainTree`), providerGroup));
// A job in the Jobs page's words, by the list that page reads; one no longer served (its extension removed) by its id.
const { roles } = useModelRoles();
const jobName = (id: string): string => {
    const role = (roles.value ?? coreRoles()).find((entry) => entry.id === id);
    return role === undefined ? id : roleLabel(role);
};
const byJob = computed(() =>
    rankByCost(current.value, jobKeyOf, (key) => jobLabelOf(key, jobName), t(`sandbox.sandboxUsage.chatsAndOtherWork`), providerGroup),
);

// savings

// Windowed server-side, unlike the spend rollup: these ledgers are row-per-command, too raw to ship whole.
const { savings } = useSavings(window);
const composition = computed(() => (savings.value === undefined ? undefined : compositionOf(savings.value.input)));
// Hidden entirely rather than showing "nothing yet": furniture on a sandbox that never enabled a cleaner.
const hasSavings = computed(() => (savings.value?.input.commands ?? 0) > 0 || savings.value?.map !== undefined);
// States its own period beside the number, since the same digits mean different things under different ranges.
const savingsPeriod = computed(() => (preset.value === `all` ? t(`sandbox.sandboxUsage.periodAllTime`) : t(`sandbox.sandboxUsage.periodThisRange`)));

// the table and the export

const tableOpen = ref(false);
const TABLE_LIMIT = 200;
// Newest first: a table is opened to check something recent.
const tableRows = computed(() => current.value.toSorted((left, right) => right.day.localeCompare(left.day)));

const exportCsv = (): void => {
    const blob = new Blob([usageCsv(tableRows.value)], { type: `text/csv;charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement(`a`);
    anchor.href = url;
    anchor.download = `usage-${window.value.from ?? `all`}-to-${window.value.to}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
};

const hasSpend = computed(() => current.value.length > 0);
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <Notice v-if="usageNotice" :of="usageNotice" />

        <div class="flex items-center gap-3 rounded-xl bg-card shadow-sm px-4 py-3">
            <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-600/10 text-link" aria-hidden="true">
                <Icon name="usage" class="text-xl" />
            </span>
            <div class="min-w-0">
                <p class="text-xs font-medium leading-relaxed text-content">{{ t(`sandbox.sandboxUsage.noIntenticCharge`) }}</p>
                <p class="mt-0.5 text-xs leading-relaxed text-muted">{{ t(`sandbox.sandboxUsage.apiPricingBasis`) }}</p>
            </div>
        </div>

        <!-- The machine's hours sit above the filters: they are this month's, and nothing the range picks scopes them. -->
        <SandboxHoursCard />

        <!-- One filter row scoping everything below; date first, the control every reader reaches for. -->
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SegmentedControl v-model="preset" :options="rangePresets()" wrap />
            <!-- These days are UTC days, at both ends: the daemon stamps every row in UTC so that last month's totals
                 cannot change when somebody moves a setting. Said out loud only to a reader whose own midnight is a
                 different moment, for whom "today" here is not the today they mean. -->
            <span
                v-if="dayBoundaryDiffers"
                class="text-2xs text-subtle"
                v-tooltip.top="{
                    title: t(`sandbox.sandboxUsage.midnightUtc`),
                    rows: [{ label: t(`sandbox.sandboxUsage.yourZone`), value: localZone() }],
                }"
            >
                {{ t(`sandbox.sandboxUsage.utcDays`) }}
            </span>
            <span class="h-4 w-px bg-line" />
            <SegmentedControl v-model="providerFilter" :options="providerOptions" size="xs" wrap />
            <button v-if="agentFilter !== undefined" type="button" class="ui-chip max-w-full" @click="clearAgentFilter">
                <Icon name="sliders-h" class="shrink-0" />
                <span class="min-w-0 break-words whitespace-normal text-left">{{ agentTitle(agentFilter) }}</span>
                <Icon name="times" class="shrink-0" />
            </button>
            <button
                type="button"
                :class="ui.iconButton('ml-auto')"
                :aria-label="t(`ui.action.refresh`)"
                v-tooltip.top="t(`ui.action.refresh`)"
                :disabled="isFetching"
                v-action="() => refetch()"
            >
                <Icon name="refresh" class="text-sm" :spin="isFetching" />
            </button>
        </div>

        <!-- Drawn as the page last looked in this sandbox, so a returning reader recognises it while the ledger sums; until
             then, a skeleton mirroring the real layout (hero, tiles, chart). -->
        <Await :of="loaded" imprint="sandbox.usage" :label="t(`sandbox.sandboxUsage.readingLedger`)">
            <template #fallback>
                <div role="status" aria-busy="true" class="flex flex-col gap-6">
                    <span class="sr-only">{{ t(`sandbox.sandboxUsage.readingLedger`) }}</span>
                    <!-- The tiles as they land: their names are fixed and drawn, their numbers bars of the numbers' height, and
                         each trend a block of the sparkline's. Then Plan limits, which is what follows them on the first screen. -->
                    <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4" aria-hidden="true">
                        <Card class="@container col-span-2 flex min-w-0 flex-col @lg:col-span-1">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.spend`) }}</div>
                            <span class="mt-1 skeleton block h-9 w-36" />
                            <span class="mt-auto pt-2"><span class="skeleton block h-2.5 w-44" /></span>
                        </Card>
                        <Card v-for="label in [t(`sandbox.sandboxUsage.turns`), t(`sandbox.sandboxUsage.tokens`)]" :key="label" class="@container flex min-w-0 flex-col">
                            <div class="text-xs text-muted">{{ label }}</div>
                            <span class="mt-1 skeleton block h-6 w-16" />
                            <span class="mt-1 skeleton block h-2.5 w-3" />
                            <span class="mt-auto pt-2"><span class="skeleton block h-5 w-full" /></span>
                        </Card>
                        <Card class="@container col-span-2 flex min-w-0 flex-col @lg:col-span-1">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.cacheHitRate`) }}</div>
                            <span class="mt-1 skeleton block h-6 w-14" />
                            <span class="mt-auto pt-2"><span class="skeleton block h-2.5 w-36" /></span>
                        </Card>
                    </div>
                    <PlanLimitsSkeleton />
                </div>
            </template>
            <template #failed="{ error }"><Notice :of="unread(error)" /></template>

            <!-- An answered ledger with no rows is the only thing that may say "never run". -->
            <template #default="{ data: ledger, refreshing }">
                <p v-if="ledger.length === 0" :class="ui.emptyState(`py-8`)">{{ t(`sandbox.sandboxUsage.noUsageYet`) }}</p>

                <!-- Everything the ledger draws, spaced as the column. Refetch dims the previous render instead of swapping in
                     skeletons: no layout jump, numbers stay readable. -->
                <div v-else class="flex flex-col gap-6 transition-opacity" :class="refreshing ? `opacity-60` : ``">
                    <!-- Spend alone is hero-sized, the rest are stat tiles. Two to a row even on a phone, with the hero and the one
                         tile that is a sentence rather than a chart spanning it: one to a row, four tiles were a screen and a
                         half of mostly empty card before the first chart. -->
                    <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
                        <Card class="@container col-span-2 flex min-w-0 flex-col @lg:col-span-1">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.spend`) }}</div>
                            <div class="mt-1 truncate text-[clamp(1.5rem,13cqi,3rem)] font-semibold leading-none tabular-nums text-content">
                                <!-- A floor, not a total, once a runtime that reports no cost is in the window. -->
                                {{ totals.costKnown ? `` : `≥ ` }}{{ formatMoney(totals.costUsd, { compact: true }) }}
                            </div>
                            <div class="mt-auto flex flex-wrap items-baseline gap-x-1.5 pt-2 text-2xs" :class="deltaTone(spendDelta)">
                                <template v-if="formatDelta(spendDelta) !== undefined">
                                    <span class="tabular-nums">{{ deltaArrow(spendDelta) }}{{ formatDelta(spendDelta) }}</span>
                                    <span class="text-subtle">{{ comparedTo }}</span>
                                </template>
                                <span v-else class="text-subtle">{{
                                    comparedTo === undefined ? t(`sandbox.words.allTime`) : t(`sandbox.sandboxUsage.noSpendInPrevious`)
                                }}</span>
                            </div>
                        </Card>

                        <Card class="@container flex min-w-0 flex-col">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.turns`) }}</div>
                            <div class="mt-1 truncate text-[clamp(1.25rem,9cqi,1.75rem)] font-semibold leading-none tabular-nums text-content">
                                {{ formatCompact(totals.turns) }}
                            </div>
                            <div class="mt-1 text-2xs tabular-nums" :class="deltaTone(turnsDelta)">
                                {{ formatDelta(turnsDelta) === undefined ? `—` : `${deltaArrow(turnsDelta)}${formatDelta(turnsDelta)}` }}
                            </div>
                            <UsageSparkline :points="turnPoints" class="mt-auto pt-2 text-subtle" />
                        </Card>

                        <Card class="@container flex min-w-0 flex-col">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.tokens`) }}</div>
                            <div class="mt-1 truncate text-[clamp(1.25rem,9cqi,1.75rem)] font-semibold leading-none tabular-nums text-content">
                                {{ formatCompact(totalTokens(totals)) }}
                            </div>
                            <div class="mt-1 text-2xs tabular-nums" :class="deltaTone(tokensDelta)">
                                {{ formatDelta(tokensDelta) === undefined ? `—` : `${deltaArrow(tokensDelta)}${formatDelta(tokensDelta)}` }}
                            </div>
                            <UsageSparkline :points="tokenPoints" class="mt-auto pt-2 text-subtle" />
                        </Card>

                        <Card class="@container col-span-2 flex min-w-0 flex-col @lg:col-span-1">
                            <div class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.cacheHitRate`) }}</div>
                            <div class="mt-1 truncate text-[clamp(1.25rem,9cqi,1.75rem)] font-semibold leading-none tabular-nums text-content">
                                {{ cacheRate === undefined ? `—` : formatPercent(cacheRate) }}
                            </div>
                            <p class="mt-auto pt-2 text-2xs text-subtle">
                                {{ t(`sandbox.sandboxUsage.promptInputCached`, { cacheReadTokens: formatCompact(totals.cacheReadTokens) }) }}
                            </p>
                        </Card>
                    </div>

                    <!-- Its own section, not phrased like the tiles above: spend and plan-week-remaining are different questions. -->
                    <PlanLimitsPanel />

                    <Section :label="t(`sandbox.sandboxUsage.costPerSession`)">
                        <template #info>{{ t(`sandbox.sandboxUsage.sessionCount`, { count: sessionCosts.count }) }}</template>
                        <Card>
                            <dl class="grid grid-cols-2 gap-3">
                                <div class="min-w-0">
                                    <dt class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.averageCost`) }}</dt>
                                    <dd class="mt-1 break-words text-2xl font-semibold tabular-nums text-content">
                                        <template v-if="sessionCosts.averageCostUsd !== undefined">
                                            {{ sessionCosts.costKnown ? `` : `≥ ` }}{{ formatMoney(sessionCosts.averageCostUsd) }}
                                        </template>
                                        <template v-else>—</template>
                                    </dd>
                                </div>
                                <div class="min-w-0">
                                    <dt class="text-xs text-muted">{{ t(`sandbox.sandboxUsage.medianCost`) }}</dt>
                                    <dd class="mt-1 break-words text-2xl font-semibold tabular-nums text-content">
                                        <template v-if="sessionCosts.medianCostUsd !== undefined">
                                            {{ sessionCosts.costKnown ? `` : `≥ ` }}{{ formatMoney(sessionCosts.medianCostUsd) }}
                                        </template>
                                        <template v-else>—</template>
                                    </dd>
                                </div>
                            </dl>
                            <p class="mt-3 text-2xs text-subtle">{{ t(`sandbox.sandboxUsage.sessionCostBasis`) }}</p>
                            <p v-if="sessionCosts.count === 0" class="mt-1 text-2xs text-muted">
                                {{ t(`sandbox.sandboxUsage.noSessionsInRange`) }}
                            </p>
                            <p v-else-if="!sessionCosts.costKnown" class="mt-1 text-2xs text-muted">
                                {{ t(`sandbox.sandboxUsage.sessionCostIncomplete`) }}
                            </p>
                        </Card>
                    </Section>

                    <Card>
                        <div class="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                            <h3 class="text-sm font-semibold text-content">
                                {{ preset === `all` ? t(`sandbox.sandboxUsage.spendPerPeriod`) : t(`sandbox.sandboxUsage.spendPerDay`) }}
                            </h3>
                            <span class="text-sm tabular-nums text-muted">{{ formatMoney(totals.costUsd) }}</span>
                        </div>
                        <UsageColumnChart v-if="hasSpend" :series="series" :providers="seriesProviders" />
                        <p v-else :class="ui.emptyState()">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
                    </Card>

                    <div class="grid gap-3 @2xl:grid-cols-2">
                        <Card>
                            <h3 class="mb-3 text-sm font-semibold text-content">{{ t(`sandbox.sandboxUsage.costByModel`) }}</h3>
                            <BarChart v-if="byModel.length > 0" :items="rankedBars(byModel)" :label-width="8" grow />
                            <p v-else :class="ui.emptyState()">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
                        </Card>
                        <Card>
                            <h3 class="mb-3 text-sm font-semibold text-content">{{ t(`sandbox.sandboxUsage.costByAgent`) }}</h3>
                            <BarChart v-if="byAgent.length > 0" :items="rankedBars(byAgent)" :label-width="8" grow />
                            <p v-else :class="ui.emptyState()">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
                        </Card>
                        <!-- The whole row: a job's label carries the extension it was spent for, too long for half of one. -->
                        <Card class="@2xl:col-span-2">
                            <h3 class="mb-3 text-sm font-semibold text-content">{{ t(`sandbox.sandboxUsage.costByJob`) }}</h3>
                            <BarChart v-if="byJob.length > 0" :items="rankedBars(byJob)" :label-width="12" grow />
                            <p v-else :class="ui.emptyState()">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
                        </Card>
                    </div>

                    <!-- Keep measured usage separate from the experimental comparison. -->
                    <Section v-if="hasSavings" class="@container" :label="t(`sandbox.sandboxUsage.tokenSavings`)">
                        <!-- `items-start`: a short card stays short, not stretched to the tallest. -->
                        <div class="grid items-start gap-3 @2xl:grid-cols-2">
                            <SavingsCard
                                :title="t(`sandbox.sandboxUsage.toolOutputAssistant`)"
                                :value="`${savings?.input.savedPct ?? 0}%`"
                                unit="of shell output removed"
                                tone="success"
                            >
                                <template #hint>
                                    <span class="block font-medium">{{ t(`sandbox.sandboxUsage.realizedNotEstimated`) }}</span>
                                    <span class="block text-muted">{{ t(`sandbox.sandboxUsage.eachStageVsInput`) }}</span>
                                </template>

                                <SavingsStackBar v-if="composition !== undefined && composition.rawTokens > 0" :composition="composition" />
                                <p v-else :class="ui.emptyState()">{{ t(`sandbox.sandboxUsage.noShellOutputCleaned`) }}</p>

                                <!-- This comparison measures the whole pipeline, including raw commands. -->
                                <p v-if="savings?.input.holdout.measuredSavedPct !== undefined" class="mt-2 text-2xs text-muted">
                                    {{ t(`sandbox.sandboxUsage.holdoutControl`) }}
                                    <span class="tabular-nums text-content">{{ savings.input.holdout.measuredSavedPct }}%</span
                                    >{{ t(`sandbox.sandboxUsage.measuredAgainst`) }} {{ savings.input.holdout.heldOut }}
                                    {{ t(`sandbox.sandboxUsage.of`) }} {{ savings.input.holdout.heldOut + savings.input.holdout.cleaned }}
                                    {{ t(`sandbox.sandboxUsage.commandsLeftRawAt`) }}
                                </p>

                                <!-- Age stated always: a frozen figure reads exactly like a live one otherwise. -->
                                <template #footnote>
                                    {{ t(`sandbox.sandboxUsage.commandCount`, { count: formatCompact(savings?.input.commands ?? 0) }) }}
                                    {{ savingsPeriod }}
                                    <template v-if="savings?.input.updatedAt !== undefined">{{
                                        t(`sandbox.sandboxUsage.lastCommand`, { updatedAt: timeAgo(savings.input.updatedAt, { days: true }) })
                                    }}</template>
                                </template>
                            </SavingsCard>
                        </div>
                    </Section>

                    <!-- How a distrusted number gets reconciled, and what discharges the palette's low-contrast fills. -->
                    <Card>
                        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                            <button
                                type="button"
                                class="flex min-w-0 flex-wrap cursor-pointer items-center gap-1.5 text-sm text-content"
                                @click="tableOpen = !tableOpen"
                            >
                                <Icon :name="tableOpen ? `chevron-down` : `chevron-right`" class="text-muted" />
                                {{ t(`sandbox.sandboxUsage.showTable`) }}
                                <span class="text-2xs text-subtle">{{
                                    t(`sandbox.sandboxUsage.rowsTurns`, { count: tableRows.length, turns: formatCompact(totals.turns) })
                                }}</span>
                            </button>
                            <button type="button" :class="ui.textButton({ size: `xs` })" :disabled="tableRows.length === 0" @click="exportCsv">
                                <Icon name="download" />{{ t(`sandbox.sandboxUsage.exportCsv`) }}
                            </button>
                        </div>

                        <div v-if="tableOpen" class="mt-3 overflow-x-auto">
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
                                    <tr v-for="(row, index) in tableRows.slice(0, TABLE_LIMIT)" :key="index" class="border-b border-line/50">
                                        <td class="py-1.5 pr-3 whitespace-nowrap">{{ row.day }}</td>
                                        <!-- Swatches identify chart series; names identify billing cards. -->
                                        <td class="py-1.5 pr-3">
                                            <span class="flex items-center gap-1.5">
                                                <span
                                                    class="size-2 shrink-0 rounded-2xs"
                                                    :style="{ background: providerColor(providerGroup(row.provider)) }"
                                                />
                                                {{ providerDisplayLabel(row.provider) }}
                                            </span>
                                        </td>
                                        <td class="py-1.5 pr-3">{{ row.model === undefined ? `—` : modelLabelFor(row.provider, row.model) }}</td>
                                        <td class="max-w-40 truncate py-1.5 pr-3">
                                            {{
                                                row.conversationId === undefined ? t(`sandbox.sandboxUsage.mainTree`) : agentTitle(row.conversationId)
                                            }}
                                        </td>
                                        <td class="py-1.5 pr-3 text-right">{{ row.turns }}</td>
                                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.inputTokens) }}</td>
                                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.outputTokens) }}</td>
                                        <td class="py-1.5 pr-3 text-right">{{ formatCompact(row.cacheReadTokens) }}</td>
                                        <td class="py-1.5 text-right text-content">
                                            {{ row.costKnown === false ? `≥ ` : `` }}{{ formatMoney(row.costUsd) }}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                            <!-- Never silently truncate a money table: say what was cut, and where the rest is. -->
                            <p v-if="tableRows.length > TABLE_LIMIT" class="mt-2 text-2xs text-subtle">
                                {{ t(`sandbox.sandboxUsage.showingMostRecentRows`, { table_limit: TABLE_LIMIT, count: tableRows.length }) }}
                            </p>
                        </div>
                    </Card>
                </div>
            </template>
        </Await>
    </div>
</template>
