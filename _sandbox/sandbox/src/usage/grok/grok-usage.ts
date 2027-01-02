import { allowanceGroups, type GroupSpec, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { opt } from "../../opt.js";
import { asNumber, asRecord, asString, clampPercent, resetFromIso, statedPeriod } from "../payload.js";
import type { ApiAnswer } from "../translator-api-call.js";

// Reader for a Grok account's allowance, the figure xAI's own Grok Build CLI shows under `/usage`. xAI meters one pool
// an account shares across Grok Build, chat and the rest, renewing weekly or monthly by plan; it publishes no five-hour
// window. All three of the sandbox's Grok sign-ins hold a token of the same xAI client, so one parser reads all three:
// Grok Build's through the CLI itself (runtimes/vendor-cli/vendor-cli-usage.ts), OpenCode's and the translator's from
// the endpoint the CLI asks. Undocumented; the shape is the CLI's `BillingConfigResponse` (xai-org/grok-build,
// xai-grok-shell/src/extensions/billing.rs, 1.0.116).

const GROK_CLI_PROXY = "https://cli-chat-proxy.grok.com/v1";
// Without `format=credits` an account on unified billing is answered in the retired monthly shape, all zeroes.
const BILLING_URL = `${GROK_CLI_PROXY}/billing?format=credits`;
const SETTINGS_URL = `${GROK_CLI_PROXY}/settings`;

/** The headers xAI's CLI proxy takes a sign-in's token under. */
export const grokHeaders = (token: string): Record<string, string> => ({
    Authorization: `Bearer ${token}`,
    // Names the client the token was issued to, as the CLI does.
    "X-XAI-Token-Auth": "xai-grok-cli",
    Accept: "application/json",
});

const DAY_S = 86_400;
const WEEK_S = 7 * DAY_S;
const MONTH_S = 30 * DAY_S;

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };

// An amount in USD cents (`{ val }`). Proto3 JSON leaves a zero out, so an empty one is a stated nothing.
const cents = (value: unknown): number | undefined => {
    const amount = asRecord(value);
    return amount === undefined ? undefined : amount[`val`] === undefined ? 0 : asNumber(amount[`val`]);
};

interface Billing {
    readonly config: Record<string, unknown>;
    // The plan by name. The CLI's answer carries it beside the config, in its own snake case.
    readonly tier: string | undefined;
}

const billingOf = (payload: unknown): Billing | undefined => {
    const envelope = asRecord(payload);
    // The CLI's own client reads an extension's answer bare or under `result`, as its extensions differ.
    const body = asRecord(envelope?.[`result`]) ?? envelope;
    const config = asRecord(body?.[`config`]);
    if (body === undefined || config === undefined) {
        return undefined;
    }
    const named = [body[`subscription_tier`], body[`subscriptionTier`], config[`subscriptionTier`]].find((value) => typeof value === "string");
    return { config, tier: typeof named === "string" ? named : undefined };
};

// The tiers xAI's CLI calls restricted (xai-grok-shell/src/tier.rs): the free one, which it also spells as an empty
// name, and X Basic. Neither has the pool a paid plan does.
const FREE_TIER = /^(?:subscription_tier_)?(?:free|x[ _]basic)?$/i;

interface Period {
    readonly seconds: number | undefined;
    readonly resetsAt: number | undefined;
}

const periodOf = (config: Record<string, unknown>): Period => {
    const current = asRecord(config[`currentPeriod`]);
    const start = resetFromIso(current?.[`start`] ?? config[`billingPeriodStart`]);
    const resetsAt = resetFromIso(current?.[`end`] ?? config[`billingPeriodEnd`]);
    const spans = start === undefined || resetsAt === undefined || resetsAt <= start ? undefined : resetsAt - start;
    const type = asString(current?.[`type`]);
    if (type === "USAGE_PERIOD_TYPE_WEEKLY") {
        return { seconds: WEEK_S, resetsAt };
    }
    // A calendar month as its own dates run it, or thirty days where they state none.
    return { seconds: spans ?? (type === "USAGE_PERIOD_TYPE_MONTHLY" ? MONTH_S : undefined), resetsAt };
};

/* HOW MUCH OF THE POOL IS USED, where the answer says. Proto3 JSON leaves a zero out here too, so a paid plan nothing
   was spent on this period names no percent. A free account names none either, and that one is not at zero: it runs on
   a rolling 24-hour token cap this endpoint does not mention. So a missing percent is a zero only on a plan known to be
   paid, in a period xAI states, with no spend reported; else it is unknown, never room. */
const usedPercent = ({ config, tier }: Billing, period: Period): number | undefined => {
    if (config[`creditUsagePercent`] !== undefined) {
        return asNumber(config[`creditUsagePercent`]);
    }
    const limit = cents(config[`monthlyLimit`]);
    const used = cents(config[`used`]);
    if (limit !== undefined && limit > 0 && used !== undefined) {
        return (used / limit) * 100;
    }
    const spent = (used ?? 0) > 0 || (cents(config[`onDemandUsed`]) ?? 0) > 0;
    const paid = tier !== undefined && !FREE_TIER.test(tier.trim());
    return paid && !spent && period.seconds !== undefined && period.resetsAt !== undefined ? 0 : undefined;
};

// Whether a turn past the pool would be billed rather than refused (AccountUsage.paidCredits): credits bought ahead,
// whose balance xAI's ledger may sign either way, or pay-as-you-go spending still under its cap.
const holdsPaidCredits = (config: Record<string, unknown>): boolean =>
    (cents(config[`prepaidBalance`]) ?? 0) !== 0 || (cents(config[`onDemandCap`]) ?? 0) > (cents(config[`onDemandUsed`]) ?? 0);

/** A billing answer as a reading. `tier` is the plan's name where it was learned apart from the answer. */
export const grokUsageFromPayload = (payload: unknown, measuredAt: number = Date.now(), tier?: string): AccountUsage | undefined => {
    const answered = billingOf(payload);
    if (answered === undefined) {
        return undefined;
    }
    const billing: Billing = { config: answered.config, tier: answered.tier ?? tier };
    const period = periodOf(billing.config);
    const used = usedPercent(billing, period);
    const freeTier = billing.tier === undefined ? undefined : FREE_TIER.test(billing.tier.trim());
    // The free plan's rolling cap has no meter. Keep the plan for placement while its allowance stays unknown.
    if (used === undefined && freeTier !== true) {
        return undefined;
    }
    const groups = used === undefined ? [] : allowanceGroups([{ group: PLAN, utilization: clampPercent(used), resetsAt: period.resetsAt, ...statedPeriod(period.seconds) }]);
    return {
        groups,
        measuredAt,
        ...opt("freeTier", freeTier),
        ...opt("paidCredits", holdsPaidCredits(billing.config) ? true : undefined),
    };
};

/** Why a billing answer held no reading, in words for a screen: a free plan's cap is one xAI publishes nowhere. */
export const grokUnread = (payload: unknown, tier?: string): string => {
    const billing = billingOf(payload);
    if (billing === undefined) {
        return "the answer carried no plan limits";
    }
    const plan = billing.tier ?? tier;
    return plan !== undefined && FREE_TIER.test(plan.trim()) ? "xAI publishes no usage figure for a free Grok plan" : "xAI's answer named no usage figure";
};

/** One GET of xAI's CLI proxy, sent by whatever holds the token. */
export interface GrokRequest {
    readonly url: string;
    readonly endpoint: string;
    // Whether the answer watch (drift/answer-vocabulary.ts) hears the answer.
    readonly watched: boolean;
}

/**
 * An account's allowance over HTTP. The endpoint does not name the plan, so an answer with no percent asks once more,
 * for the plan, to tell a paid account at zero from a free one; that second answer is xAI's feature settings, whose
 * churn is no change to anything read here, so it goes unwatched.
 */
export const readGrokUsage = async (
    ask: (request: GrokRequest) => Promise<ApiAnswer>,
    measuredAt: number,
): Promise<{ readonly usage: AccountUsage } | { readonly failure: string }> => {
    const billing = await ask({ url: BILLING_URL, endpoint: "grok:billing", watched: true });
    if ("failure" in billing) {
        return billing;
    }
    const stated = grokUsageFromPayload(billing.payload, measuredAt);
    if (stated !== undefined) {
        return { usage: stated };
    }
    const answered = billingOf(billing.payload);
    if (answered === undefined || answered.tier !== undefined) {
        return { failure: grokUnread(billing.payload) };
    }
    const settings = await ask({ url: SETTINGS_URL, endpoint: "grok:settings", watched: false });
    if ("failure" in settings) {
        return settings;
    }
    const plan = asRecord(settings.payload)?.[`subscription_tier_display`];
    const tier = typeof plan === "string" ? plan : undefined;
    const usage = grokUsageFromPayload(billing.payload, measuredAt, tier);
    return usage === undefined ? { failure: grokUnread(billing.payload, tier) } : { usage };
};
