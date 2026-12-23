import "@intentic/testing/dom";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { HOSTED_PLAN } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { hostedLane, hostedPlanState } from "../../testing/hostedPlan";
import { inSetup } from "../../testing/inSetup";
import { useHostedPlan } from "./useHostedPlan";

// `offered` is what every door to a plan is drawn from: Billing's row in settings, the palette, search, each upgrade.
// In a browser it is the platform's answer; the Android app's is in features/setup/tests/noPlansForSale.test.ts.
afterEach(() => queryClient.clear());

it.each([true, false])(`offers a plan in a browser where the platform sells one: %p`, (enabled) => {
    queryClient.setQueryData(HOSTED_PLAN.every, { ...hostedPlanState(hostedLane()), enabled });
    const { result, stop } = inSetup(() => useHostedPlan(), { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
    expect(result.offered.value).toBe(enabled);
    stop();
});
