<script setup lang="ts">
import { Await, Card, formatCompact, Notice, type NoticeModel, Section, SegmentedControl, timeAgo, ui, vAction } from "@intentic/ui";
import { localZone, sameClock, UTC } from "@intentic/sandbox-contract/time";
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAgents } from "../../../models/fleet/useAgents";
import { providerAccounts, translatorAccounts } from "../../../models/providers/providerAccounts";
import { providerGroup, providerGroupLabel } from "../../../models/providers/providerCatalog";
import { planLimitRows, planLimitSummary } from "../../../models/providers/usageStatus";
import { useSavings } from "./useSavings";
import { useUsage } from "./useUsage";
import PlanLimitsPanel from "./PlanLimitsPanel.vue";
import SandboxHoursCard from "./SandboxHoursCard.vue";
import { compositionOf } from "./savingsChart";
import SavingsCard from "./SavingsCard.vue";
import SavingsStackBar from "./SavingsStackBar.vue";
import UsageBreakdown from "./UsageBreakdown.vue";
import UsageLedger from "./UsageLedger.vue";
import UsageOverview from "./UsageOverview.vue";
import UsageRhythm from "./UsageRhythm.vue";
import UsageTokens from "./UsageTokens.vue";
import { inWindow, previousWindow, providersIn, rangePresets, type RangePreset, todayUtc, type UsageMeasure, windowFor } from "./usageChart";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// The Usage tab answers two questions that share no filter, so they are two parts of the page rather than one column:
//   - SPEND: what this sandbox's agents have used, at API rates, scoped by the one filter row above it: how much and
//     from whom (the overview), on what (the breakdown), when (the activity map), in what kind of tokens, what the
//     token-reduction settings were worth, and the rows themselves.
//   - PLAN LIMITS: how much of every connected plan is left, and whether this sandbox's awake time costs hours. Both
//     are right now and account-wide, so no date or provider pick can scope them.
// A deep link to `#accounts` (the plan limits' own anchor) opens the second part.

const t = useT();

const route = useRoute();
const router = useRouter();

// Set by the deep link from an agent card, or by pressing an agent in the breakdown (`?agent=<id>`): the whole part
// narrows to one agent.
const agentFilter = computed<string | undefined>(() => (typeof route.query[`agent`] === `string` ? route.query[`agent`] : undefined));
const agentQuery = computed(() => (agentFilter.value === undefined ? {} : { agent: agentFilter.value }));
const showAgent = (id: string | undefined): void => {
    void router.replace(here(page.sandboxSettings(`usage`, { query: id === undefined ? {} : { agent: id } })));
};

// which part

type UsageView = "spend" | "limits";
const view = computed<UsageView>({
    get: () => (route.query[`view`] === `limits` || route.hash === `#accounts` ? `limits` : `spend`),
    set: (next) => {
        void router.replace(here(page.sandboxSettings(`usage`, { query: next === `limits` ? { view: next } : agentQuery.value })));
    },
});
// A plan that needs a person shows on the part's name, so the reader on Spend knows to look.
const needsAction = computed(() => planLimitSummary(planLimitRows(providerAccounts.value, translatorAccounts.value)).attention.length > 0);
const views = computed(() => {
    const spend = { label: t(`sandbox.sandboxUsage.spendView`), value: `spend` as const };
    const limits = { label: t(`shared.planLimits`), value: `limits` as const };
    const flagged = { ...limits, mark: `exclamation-circle` as const, markTitle: t(`sandbox.planLimitsPanel.needsAction`) };
    return [spend, needsAction.value ? flagged : limits];
});

// the ledger

const { rows, loaded, isFetching, refetch } = useUsage();
const unread = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`sandbox.sandboxUsage.couldntReadSandboxsUsage`), detail });
const usageNotice = computed(() => {
    const read = loaded.value;
    return read.state === `ready` && read.refreshError !== undefined ? unread(read.refreshError) : undefined;
});
const { fleet } = useAgents();
const agentTitle = (id: string): string => fleet.value.find((agent) => agent.id === id)?.title ?? `${id.slice(0, 8)}…`;

// filters: one row, above everything, scoping everything

const preset = ref<RangePreset>(`30d`);
const measure = ref<UsageMeasure>(`cost`);
const measures = computed(() => [
    { label: t(`sandbox.sandboxUsage.cost`), value: `cost` as const },
    { label: t(`sandbox.sandboxUsage.tokens`), value: `tokens` as const },
]);
const providerFilter = ref<string>(`all`);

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

// Lists every provider the ledger has ever seen, not just this window, so options don't appear or vanish as the
// range changes. Folded by `providerGroup` so every locally-run model is one pill, however many deleted cards still own
// an id.
const providerOptions = computed(() => [
    { label: t(`shared.allProviders`), value: `all` },
    ...providersIn(rows.value, providerGroup).map((provider) => ({ label: providerGroupLabel(provider), value: provider })),
]);

// savings

// Windowed server-side, unlike the spend rollup: these ledgers are row-per-command, too raw to ship whole.
const { savings } = useSavings(window);
const composition = computed(() => (savings.value === undefined ? undefined : compositionOf(savings.value.input)));
// Hidden entirely rather than showing "nothing yet": furniture on a sandbox that never enabled a cleaner.
const hasSavings = computed(() => (savings.value?.input.commands ?? 0) > 0 || savings.value?.map !== undefined);
// States its own period beside the number, since the same digits mean different things under different ranges.
const savingsPeriod = computed(() => (preset.value === `all` ? t(`sandbox.sandboxUsage.periodAllTime`) : t(`sandbox.sandboxUsage.periodThisRange`)));
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <SegmentedControl v-model="view" :options="views" variant="underline" />

        <template v-if="view === `limits`">
            <!-- What this sandbox's awake time costs, then every plan's room: both now, both account-wide. -->
            <SandboxHoursCard />
            <PlanLimitsPanel />
        </template>

        <template v-else>
            <Notice v-if="usageNotice" :of="usageNotice" />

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
                <SegmentedControl v-model="measure" :options="measures" size="xs" />
                <SegmentedControl v-if="providerOptions.length > 2" v-model="providerFilter" :options="providerOptions" size="xs" wrap />
                <button v-if="agentFilter !== undefined" type="button" class="ui-chip max-w-full" @click="showAgent(undefined)">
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

            <!-- Drawn as the page last looked in this sandbox, so a returning reader recognises it while the ledger sums;
                 until then, an outline of the overview it opens on. -->
            <Await :of="loaded" imprint="sandbox.usage" :label="t(`sandbox.sandboxUsage.readingLedger`)">
                <template #fallback>
                    <div role="status" aria-busy="true">
                        <span class="sr-only">{{ t(`sandbox.sandboxUsage.readingLedger`) }}</span>
                        <Card class="@container flex flex-col gap-6" aria-hidden="true">
                            <div class="grid gap-6 @3xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] @3xl:gap-8">
                                <div class="flex flex-col gap-2">
                                    <span class="skeleton block h-3 w-28" />
                                    <span class="skeleton block h-12 w-44" />
                                    <span class="skeleton block h-2.5 w-36" />
                                </div>
                                <span class="skeleton block h-44 w-full" />
                            </div>
                            <div class="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-line-subtle pt-5 @md:grid-cols-3 @3xl:grid-cols-5">
                                <span v-for="index in 5" :key="index" class="flex flex-col gap-1.5">
                                    <span class="skeleton block h-2.5 w-14" />
                                    <span class="skeleton block h-5 w-20" />
                                </span>
                            </div>
                        </Card>
                    </div>
                </template>
                <template #failed="{ error }"><Notice :of="unread(error)" /></template>

                <!-- An answered ledger with no rows is the only thing that may say "never run". -->
                <template #default="{ data: ledger, refreshing }">
                    <p v-if="ledger.length === 0" :class="ui.emptyState(`py-8`)">{{ t(`sandbox.sandboxUsage.noUsageYet`) }}</p>

                    <!-- Refetch dims the previous render instead of swapping in skeletons: no layout jump, numbers stay readable. -->
                    <div v-else class="flex flex-col gap-8 transition-opacity" :class="refreshing ? `opacity-60` : ``">
                        <p v-if="current.length === 0" :class="ui.emptyState(`py-6`)">{{ t(`sandbox.sandboxUsage.noUsageInRange`) }}</p>
                        <template v-else>
                            <UsageOverview :current :previous :window :compared-to="comparedTo" :measure />

                            <UsageBreakdown :current :measure @agent="showAgent" />

                            <!-- Two different shapes side by side where there is room: a calendar, and a split. -->
                            <div class="grid items-stretch gap-8 @4xl:grid-cols-2 @4xl:gap-4">
                                <UsageRhythm :current :window :measure />
                                <UsageTokens :current :previous />
                            </div>
                        </template>

                        <!-- Keep measured usage separate from the experimental comparison. -->
                        <Section v-if="hasSavings" class="@container" :label="t(`sandbox.sandboxUsage.tokenSavings`)">
                            <!-- `items-start`: a short card stays short, not stretched to the tallest. -->
                            <div class="grid items-start gap-3 @2xl:grid-cols-2">
                                <SavingsCard
                                    :title="t(`sandbox.sandboxUsage.toolOutputAssistant`)"
                                    :value="`${savings?.input.savedPct ?? 0}%`"
                                    :unit="t(`sandbox.sandboxUsage.ofShellOutputRemoved`)"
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

                        <UsageLedger :current :window :agent-title="agentTitle" />
                    </div>
                </template>
            </Await>
        </template>
    </div>
</template>
