import { allowanceGroups, type GroupSpec, type MeterSpec, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AnswerWatch } from "../drift/answer-vocabulary.js";
import { directCall } from "../calls/direct-call.js";
import type { HeadroomReading } from "../headroom.js";
import { asNumber, asRecord, clampPercent, statedPeriod } from "../payload.js";
import { z } from "zod";

// Reader for a Muse Code plan's allowance: a short window (five hours) inside a week, both shared by every model. Meta
// says it in two places, and both are read here. A turn hears it from its own Muse Code, which passes on what each
// model answer carried. At rest it is in the answer that issues the key, which is what `muse usage` asks; that
// answer belongs to the sign-in's token, never to the key a turn runs on.

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
const WEEK_S = 7 * 86_400;

/** Muse Code's own account of the plan (`usage/changed`, @muse-code/sdk's SubscriptionUsage), as far as it is read. */
export interface MusePlanUsage {
    readonly window: { readonly usedPercent: number; readonly windowDurationMins: number; readonly resetsAtMs: number };
    readonly weekly: { readonly usedPercent: number; readonly resetsAtMs: number };
}

interface Pool {
    readonly used: number | undefined;
    // Epoch seconds.
    readonly resetsAt: number | undefined;
    readonly periodSeconds: number | undefined;
}

// Meta counts past a full window, which reads as full. A pool that names no reset is one nothing has started yet.
const meterOf = ({ used, resetsAt, periodSeconds }: Pool): MeterSpec[] =>
    used === undefined
        ? []
        : [
              {
                  group: PLAN,
                  utilization: clampPercent(used),
                  resetsAt: resetsAt === undefined || resetsAt <= 0 ? undefined : Math.floor(resetsAt),
                  ...statedPeriod(periodSeconds),
              },
          ];

/** What Muse Code told a turn, as allowance groups. */
export const musePlanGroups = ({ window, weekly }: MusePlanUsage): AllowanceGroup[] =>
    allowanceGroups([
        ...meterOf({ used: weekly.usedPercent, resetsAt: weekly.resetsAtMs / 1000, periodSeconds: WEEK_S }),
        ...meterOf({ used: window.usedPercent, resetsAt: window.resetsAtMs / 1000, periodSeconds: window.windowDurationMins * 60 }),
    ]);

/** The key endpoint's `subs_usage`, as allowance groups: the same pools in snake case, their resets in seconds. */
export const museSubscriptionGroups = (subscription: unknown): AllowanceGroup[] => {
    const usage = asRecord(subscription);
    const window = asRecord(usage?.[`window`]);
    const weekly = asRecord(usage?.[`weekly`]);
    const minutes = asNumber(window?.[`window_duration_mins`]);
    return allowanceGroups([
        ...meterOf({ used: asNumber(weekly?.[`used_percent`]), resetsAt: asNumber(weekly?.[`resets_at`]), periodSeconds: WEEK_S }),
        ...meterOf({
            used: asNumber(window?.[`used_percent`]),
            resetsAt: asNumber(window?.[`resets_at`]),
            periodSeconds: minutes === undefined ? undefined : minutes * 60,
        }),
    ]);
};

// What is read of the key endpoint's answer, each as whatever it says: a field of another shape costs the reading, no more.
const KeyAnswerSchema = z.object({ require_payment: z.json().optional(), is_subs_active: z.json().optional(), subs_usage: z.json().optional() });

/**
 * One account's allowance at rest, asked with its sign-in's token. The answer also holds the key and who the account is,
 * so the answer watch hears `subs_usage` alone. Meta leaves that out until the plan is first used in a new window: no
 * reading, never zero, since the week beside it may be nearly spent.
 */
export const readMuseUsage = async (input: {
    readonly signInToken: string;
    readonly url: string;
    readonly userAgent: string;
    readonly fetchFn: typeof fetch;
    readonly watch?: AnswerWatch | undefined;
}): Promise<HeadroomReading> => {
    const answer = await directCall(
        input.url,
        {
            method: "POST",
            headers: {
                authorization: `Bearer ${input.signInToken}`,
                "content-type": "application/json",
                accept: "application/json",
                "user-agent": input.userAgent,
            },
            // What Muse Code itself sends as it starts: the key it has, with nothing set up on the account.
            body: JSON.stringify({ onboard: false }),
        },
        input.fetchFn,
    );
    if ("failure" in answer) {
        return { groups: [], ...answer };
    }
    const { data } = KeyAnswerSchema.safeParse(answer.payload);
    if (data === undefined) {
        return { groups: [], failure: "the answer carried no plan limits" };
    }
    if (data.require_payment === true || data.is_subs_active === false) {
        return { groups: [], failure: "this account has no active Muse Code plan" };
    }
    const { subs_usage } = data;
    if (subs_usage === undefined || subs_usage === null) {
        return { groups: [], failure: "Meta names no usage until the plan is used in a new window" };
    }
    input.watch?.observe("meta:muse-code/key", { subs_usage });
    const groups = museSubscriptionGroups(subs_usage);
    return groups.length > 0 ? { groups } : { groups, failure: "the answer carried no plan limits" };
};
