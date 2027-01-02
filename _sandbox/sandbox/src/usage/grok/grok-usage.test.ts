import { windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { type GrokRequest, grokUnread, grokUsageFromPayload, readGrokUsage } from "./grok-usage.js";
import type { ApiAnswer } from "../translator-api-call.js";

/* xAI's billing answer as its CLI's own source writes it (xai-org/grok-build, extensions/billing.rs): one shared pool,
   weekly or monthly, whose zeroes proto3 JSON leaves out. */

const MEASURED = Date.parse("2026-12-23T12:00:00Z");
const WEEKLY = { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-12-20T00:00:00Z", end: "2026-12-27T00:00:00Z" };
const MONTHLY = { type: "USAGE_PERIOD_TYPE_MONTHLY", start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" };
const seconds = (instant: string): number => Date.parse(instant) / 1000;

test("a weekly plan reads as one week every model spends, at the figure xAI states", () => {
    const answer = {
        config: {
            creditUsagePercent: 42.5,
            currentPeriod: WEEKLY,
            onDemandCap: {},
            onDemandUsed: {},
            prepaidBalance: {},
            isUnifiedBillingUser: true,
            productUsage: [{ product: "PRODUCT_GROK_BUILD", usagePercent: 40 }],
        },
        subscription_tier: "SuperGrok",
    };
    expect(grokUsageFromPayload(answer, MEASURED)).toEqual({
        measuredAt: MEASURED,
        freeTier: false,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [{ id: "plan:7d", utilization: 42.5, resetsAt: seconds(WEEKLY.end), periodSeconds: 604_800, gates: "all" }],
            },
        ],
    });
    // The CLI's client takes an extension's answer under `result` too.
    expect(grokUsageFromPayload({ result: answer }, MEASURED)).toEqual(grokUsageFromPayload(answer, MEASURED));
});

test("a monthly plan's window runs as long as its own dates, or thirty days where they state none", () => {
    const window = (currentPeriod: unknown) => windowsOf(grokUsageFromPayload({ config: { creditUsagePercent: 7, currentPeriod } }, MEASURED));
    expect(window(MONTHLY)).toMatchObject([{ id: "plan:1mo", utilization: 7, periodSeconds: 31 * 86_400, resetsAt: seconds(MONTHLY.end) }]);
    expect(window({ type: MONTHLY.type, end: MONTHLY.end })).toMatchObject([{ id: "plan:1mo", periodSeconds: 30 * 86_400 }]);
});

test("a figure just short of spent stays short of it, and one past it is full", () => {
    const used = (creditUsagePercent: number) => windowsOf(grokUsageFromPayload({ config: { creditUsagePercent, currentPeriod: WEEKLY } }))[0]?.utilization;
    expect(used(99.994)).toBe(99.994);
    expect(used(104)).toBe(100);
});

test("a paid plan nothing was spent on names no percent, which reads as zero", () => {
    const unspent = { config: { currentPeriod: WEEKLY, onDemandUsed: {} } };
    expect(windowsOf(grokUsageFromPayload({ ...unspent, subscription_tier: "SuperGrok Heavy" }))).toMatchObject([{ id: "plan:7d", utilization: 0 }]);
    // The plan's name as the settings endpoint gave it, where the answer names none.
    expect(windowsOf(grokUsageFromPayload(unspent, MEASURED, "SuperGrok"))).toMatchObject([{ id: "plan:7d", utilization: 0 }]);
});

// A free account names no percent either, and runs on a daily token cap the answer does not mention: unknown is not room.
test("a known free plan with no meter stays unmeasured, an unreadable answer has no tier", () => {
    const config = { currentPeriod: WEEKLY };
    for (const tier of ["Free", " FREE ", "SUBSCRIPTION_TIER_FREE", "", "X Basic", "x_basic"]) {
        expect(grokUsageFromPayload({ config, subscription_tier: tier }, MEASURED), tier).toEqual({ groups: [], measuredAt: MEASURED, freeTier: true });
        expect(grokUnread({ config, subscription_tier: tier }), tier).toBe("xAI publishes no usage figure for a free Grok plan");
    }
    expect(grokUsageFromPayload({ config })).toBeUndefined();
    expect(grokUnread({ config })).toBe("xAI's answer named no usage figure");
    expect(grokUsageFromPayload({ config: { ...config, onDemandUsed: { val: 120 } }, subscription_tier: "SuperGrok" })).toBeUndefined();
    expect(grokUsageFromPayload({ config: {}, subscription_tier: "SuperGrok" })).toBeUndefined();
});

test("an account still on the older monthly budget reads as the share of it spent", () => {
    const usage = grokUsageFromPayload({
        config: { monthlyLimit: { val: "2000" }, used: { val: 500 }, billingPeriodStart: "2026-12-01T00:00:00Z", billingPeriodEnd: "2027-01-01T00:00:00Z" },
    });
    expect(windowsOf(usage)).toMatchObject([{ id: "plan:1mo", utilization: 25, resetsAt: seconds("2027-01-01T00:00:00Z") }]);
});

test("credits bought ahead or spending left under a cap are said beside the pool, never as room in it", () => {
    const spent = (extra: object) => grokUsageFromPayload({ config: { creditUsagePercent: 100, currentPeriod: WEEKLY, ...extra } });
    expect(spent({})?.paidCredits).toBeUndefined();
    // The ledger signs a balance either way.
    expect(spent({ prepaidBalance: { val: -500 } })?.paidCredits).toBe(true);
    expect(spent({ onDemandCap: { val: 1_000 }, onDemandUsed: { val: 400 } })?.paidCredits).toBe(true);
    expect(spent({ onDemandCap: { val: 1_000 }, onDemandUsed: { val: 1_000 } })?.paidCredits).toBeUndefined();
    expect(windowsOf(spent({ prepaidBalance: { val: 500 } }))).toMatchObject([{ utilization: 100 }]);
});

test("an answer in no shape this reads is no reading", () => {
    for (const answer of [undefined, null, "billing", [], {}, { config: null }, { config: { creditUsagePercent: "lots", currentPeriod: WEEKLY } }]) {
        expect(grokUsageFromPayload(answer)).toBeUndefined();
    }
    expect(grokUnread({})).toBe("the answer carried no plan limits");
});

describe("read over HTTP", () => {
    const asking = (billing: ApiAnswer, settings: ApiAnswer = { failure: "not asked for" }) => {
        const asked: GrokRequest[] = [];
        const read = readGrokUsage(async (request) => {
            asked.push(request);
            return request.url.endsWith("/settings") ? settings : billing;
        }, MEASURED);
        return { read, asked };
    };

    test("a stated figure is one request, in the credits shape", async () => {
        const { read, asked } = asking({ payload: { config: { creditUsagePercent: 12, currentPeriod: WEEKLY } } });
        expect(windowsOf(await read.then((answer) => ("usage" in answer ? answer.usage : undefined)))).toMatchObject([{ id: "plan:7d", utilization: 12 }]);
        expect(asked).toEqual([{ url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits", endpoint: "grok:billing", watched: true }]);
    });

    test("a missing one asks which plan it is, and reads zero only on a paid one", async () => {
        const unspent = { payload: { config: { currentPeriod: { ...WEEKLY } } } };
        const paid = asking(unspent, { payload: { subscription_tier_display: "SuperGrok" } });
        expect(await paid.read).toMatchObject({ usage: { groups: [{ windows: [{ id: "plan:7d", utilization: 0 }] }] } });
        // Settings are feature flags whose churn is nobody's news.
        expect(paid.asked.map(({ url, watched }) => [url, watched])).toEqual([
            ["https://cli-chat-proxy.grok.com/v1/billing?format=credits", true],
            ["https://cli-chat-proxy.grok.com/v1/settings", false],
        ]);
        expect(await asking(unspent, { payload: { subscription_tier_display: "Free" } }).read).toEqual({ usage: { groups: [], measuredAt: MEASURED, freeTier: true } });
        expect(await asking(unspent, { payload: {} }).read).toEqual({ failure: "xAI's answer named no usage figure" });
        expect(await asking(unspent, { failure: "HTTP 503" }).read).toEqual({ failure: "HTTP 503" });
    });

    test("a refusal is xAI's own, and asks nothing more", async () => {
        const { read, asked } = asking({ failure: "Invalid or expired credentials" });
        expect(await read).toEqual({ failure: "Invalid or expired credentials" });
        expect(asked).toHaveLength(1);
    });
});
