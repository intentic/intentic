import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import type { TranslatorGateway } from "../../providers/translator-gateway.js";
import { recordQueries } from "./failure-queries.js";

// What the gateway made of a routed model's refusals since the request began is the latest thing it handed the loop; what
// it saw before then (900) is another request's.
test.each<[string | undefined, { spent?: number; throttled?: number; benched?: number }]>([
    ["throttled", { spent: 1_100, throttled: 1_200 }],
    ["spent", { spent: 1_300, throttled: 1_200 }],
    ["benched", { spent: 1_100, throttled: 1_200, benched: 1_300 }],
    ["spent", { spent: 1_100, throttled: 900 }],
    [undefined, { spent: 900, throttled: 800, benched: 900 }],
    // A round that filed a spent probe and then handed back a throttle did both at once: the throttle.
    ["throttled", { spent: 1_100, throttled: 1_100 }],
])("the translator gateway's verdict is %s for %p", (verdict, { spent, throttled, benched }) => {
    const translatorGateway = unstubbed<TranslatorGateway>("translatorGateway", { attributedAt: () => spent, throttledAt: () => throttled, benchedAt: () => benched });
    expect(recordQueries(unstubbed<Services>("services", { translatorGateway }), 1_000).gatewayRefused?.("gemini", "gemini-3.8-flash-high")).toBe(verdict as never);
});
