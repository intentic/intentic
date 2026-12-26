<script setup lang="ts">
import { Await, formatCompact, Notice, type NoticeModel, Section, timeAgo, ui, useRemembered } from "@intentic/ui";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAgents } from "../../../models/fleet/useAgents";
import { providerGroup, providerGroupLabel } from "../../../models/providers/providerCatalog";
import { useSavings } from "./useSavings";
import { useUsage } from "./useUsage";
import { compositionOf } from "./savingsChart";
import SavingsCard from "./SavingsCard.vue";
import SavingsStackBar from "./SavingsStackBar.vue";
import UsageBreakdown from "./UsageBreakdown.vue";
import UsageFilters from "./UsageFilters.vue";
import UsageLedger from "./UsageLedger.vue";
import UsageOverview from "./UsageOverview.vue";
import UsageRhythm from "./UsageRhythm.vue";
import UsageSpendOutline from "./UsageSpendOutline.vue";
import UsageTokens from "./UsageTokens.vue";
import { inWindow, previousWindow, providersIn, rangePresets, type RangePreset, todayUtc, type UsageMeasure, windowFor } from "./usageChart";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// SPEND, the first of Usage's two parts (SandboxUsage.vue): what this sandbox's agents have used, at API rates, scoped
// by the one filter row above it: how much and from whom (the overview), on what (the breakdown), when (the activity
// map), in what kind of tokens, what the token-reduction settings were worth, and the rows themselves.

const t = useT();

const route = useRoute();
const router = useRouter();

// Set by the deep link from an agent card, or by pressing an agent in the breakdown (`?agent=<id>`): the whole part
// narrows to one agent.
const agentFilter = computed<string | undefined>(() => (typeof route.query[`agent`] === `string` ? route.query[`agent`] : undefined));
const showAgent = (id: string | undefined): void => {
    void router.replace(here(page.sandboxSettings(`usage`, { query: id === undefined ? {} : { agent: id } })));
};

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

const preset = useRemembered<RangePreset>(
    `usage.range`,
    `30d`,
    `filter`,
    rangePresets().map(({ value }) => value),
);
const measure = useRemembered<UsageMeasure>(`usage.measure`, `cost`, `look`, [`cost`, `tokens`]);
const providerFilter = useRemembered<string>(`usage.provider`, `all`, `filter`);

// Today in UTC: the ledger's own calendar, so the window bounds and the rows' days can't disagree.
const today = computed(() => todayUtc());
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
        <Notice v-if="usageNotice" :of="usageNotice" />

        <!-- One filter row scoping everything below; date first, the control every reader reaches for. -->
        <UsageFilters
            v-model:preset="preset"
            v-model:measure="measure"
            v-model:provider="providerFilter"
            :provider-options="providerOptions"
            :reading="loaded.state === `waiting`"
            :agent="agentFilter === undefined ? undefined : agentTitle(agentFilter)"
            :busy="isFetching"
            @clear-agent="showAgent(undefined)"
            :refresh="refetch"
        />

        <!-- Drawn as the page last looked in this sandbox, so a returning reader recognises it while the ledger sums;
             until then, an outline of the overview it opens on. -->
        <Await :of="loaded" imprint="sandbox.usage" :label="t(`sandbox.sandboxUsage.readingLedger`)">
            <!-- Until it has been seen once, the outline the wait for this part's code draws too (UsageSpendOutline.vue). -->
            <template #fallback><UsageSpendOutline :filters="false" :measure /></template>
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
    </div>
</template>
