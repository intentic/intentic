<script lang="ts">
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import PlanLimitsSkeleton from "./PlanLimitsSkeleton.vue";
import UsageSpendOutline from "./UsageSpendOutline.vue";

// The two parts' tabs are this section's frame, the same whatever the ledger says, so the hub imports this file as it is
// and the tabs stand while a part's code is on its way; each part is a chunk of its own (lazySection.ts), drawn meanwhile
// as its own first read draws it. Module scope, as the hub's own sections are, so a part drawn once draws at once after.
const UsageSpend = lazySection(`UsageSpend`, () => import("./UsageSpend.vue"), UsageSpendOutline);
const UsageLimits = lazySection(`UsageLimits`, () => import("./UsageLimits.vue"), PlanLimitsSkeleton);
</script>

<script setup lang="ts">
import { SegmentedControl, Stage } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { planRows } from "../../../models/providers/usage/planRows";
import { planLimitSummary } from "../../../models/providers/usage/usageStatus";

// The Usage tab answers two questions that share no filter, so they are two parts of the page rather than one column:
//   - SPEND (UsageSpend.vue): what this sandbox's agents have used, at API rates, scoped by the one filter row above it.
//   - PLAN LIMITS (UsageLimits.vue): how much of every connected plan is left, and whether this sandbox's awake time
//     costs hours. Both are right now and account-wide, so no date or provider pick can scope them.
// A deep link to `#accounts` (the plan limits' own anchor) opens the second part.

const t = useT();

const route = useRoute();
const router = useRouter();

// An agent a link narrowed Spend to (`?agent=<id>`), kept when the reader comes back to Spend from the limits.
const agentQuery = computed(() => (typeof route.query[`agent`] === `string` ? { agent: route.query[`agent`] } : {}));

type UsageView = "spend" | "limits";
const view = computed<UsageView>({
    get: () => (route.query[`view`] === `limits` || route.hash === `#accounts` ? `limits` : `spend`),
    set: (next) => {
        void router.replace(here(page.sandboxSettings(`usage`, { query: next === `limits` ? { view: next } : agentQuery.value })));
    },
});
// A plan that needs a person shows on the part's name, so the reader on Spend knows to look.
const needsAction = computed(() => planLimitSummary(planRows.value).attention.length > 0);
const views = computed(() => {
    const spend = { label: t(`sandbox.sandboxUsage.spendView`), value: `spend` as const };
    const limits = { label: t(`shared.planLimits`), value: `limits` as const };
    const flagged = { ...limits, tone: `warning` as const, mark: `exclamation-circle` as const, markTitle: t(`sandbox.planLimitsPanel.needsAction`) };
    return [spend, needsAction.value ? flagged : limits];
});

// The other part, warmed at idle once the open one has drawn, so switching tabs draws at once.
useSectionWarmup(() => [UsageSpend, UsageLimits]);
</script>

<template>
    <div class="@container flex flex-col gap-6 pointer-coarse:gap-4">
        <!-- Tabs, as parts are, a size below Records' own tabs (Agent runs, Security & changes, Usage) right above. -->
        <SegmentedControl v-model="view" :options="views" variant="underline" size="xs" class="pointer-coarse:-mt-3" />
        <Stage :at="view" by="view" view="flex flex-col gap-6 pointer-coarse:gap-4">
            <UsageLimits v-if="view === `limits`" />
            <UsageSpend v-else />
        </Stage>
    </div>
</template>
