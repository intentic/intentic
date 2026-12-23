import { allowanceGroups, type GroupSpec, type MeterSpec, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AnswerWatch } from "../drift/answer-vocabulary.js";
import { directCall } from "../calls/direct-call.js";
import type { HeadroomReading } from "../headroom.js";
import { asNumber, asRecord, asString, clampPercent, statedPeriod } from "../payload.js";

// Reader for a GLM Coding Plan's allowance, from the endpoint behind the plan's own usage page. It takes the key a turn
// runs on, and both estates answer it on the host that serves their models. Undocumented; the shape is what the plan's
// published usage tools read, and the refusals below were observed on api.z.ai and open.bigmodel.cn (2026-12-23).

const QUOTA_PATH = "/api/monitor/usage/quota/limit";

const HOUR_S = 3_600;
const DAY_S = 86_400;

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
// The plan's web search, page reader and repository tools, counted in calls: a full one stops those tools, never a turn.
const TOOLS: GroupSpec = { id: "web-tools", label: "Web tools", gates: "none" };

// A plan's model pools: plans bought before the change to credits meter tokens, later ones credits.
const PLAN_LIMITS = new Set(["TOKENS_LIMIT", "CREDIT_LIMIT"]);
// Named for time and nothing to do with the five-hour window: this row is the month of web-tool calls.
const TOOLS_LIMIT = "TIME_LIMIT";

// A window's length is a count of a unit, each written as a number.
const UNIT_SECONDS: Record<number, number> = { 1: DAY_S, 3: HOUR_S, 5: 30 * DAY_S, 6: 7 * DAY_S };

const periodOf = (limit: Record<string, unknown>): number | undefined => {
    const unit = asNumber(limit[`unit`]);
    const count = asNumber(limit[`number`]);
    const seconds = unit === undefined ? undefined : UNIT_SECONDS[unit];
    return seconds === undefined || count === undefined || count <= 0 ? undefined : seconds * count;
};

// Percent used, as stated, else from the counts beside it: `usage` is the cap and `currentValue` what is gone of it.
const usedOf = (limit: Record<string, unknown>): number | undefined => {
    const stated = asNumber(limit[`percentage`]);
    if (stated !== undefined) {
        return stated;
    }
    const cap = asNumber(limit[`usage`]);
    const used = asNumber(limit[`currentValue`]);
    return cap === undefined || cap <= 0 || used === undefined ? undefined : (used / cap) * 100;
};

const SKEW_S = 60;

// Milliseconds on this wire. A window that has not started names none, and one further off than the window is long is
// not its reset (Z.ai has sent five-hour resets days away): believed, it would bench the account until then.
const resetOf = (limit: Record<string, unknown>, periodSeconds: number | undefined, measuredAt: number): number | undefined => {
    const at = asNumber(limit[`nextResetTime`]);
    if (at === undefined || at <= 0) {
        return undefined;
    }
    const seconds = Math.floor(at / 1000);
    return periodSeconds !== undefined && seconds - measuredAt / 1000 > periodSeconds + SKEW_S ? undefined : seconds;
};

const meterOf = (entry: unknown, measuredAt: number): MeterSpec | undefined => {
    const limit = asRecord(entry);
    const type = asString(limit?.[`type`]);
    const group = type === TOOLS_LIMIT ? TOOLS : type !== undefined && PLAN_LIMITS.has(type) ? PLAN : undefined;
    const used = limit === undefined ? undefined : usedOf(limit);
    if (limit === undefined || group === undefined || used === undefined) {
        return undefined;
    }
    const period = periodOf(limit);
    // A calendar month runs a day past the thirty the unit is taken as.
    const resetsAt = resetOf(limit, period !== undefined && period >= 28 * DAY_S ? period + DAY_S : period, measuredAt);
    return {
        group,
        // Two rows whose lengths this build cannot read would share the group's one id, and the second would be lost.
        id: period === undefined ? `${group.id}:${String(limit[`unit`])}x${String(limit[`number`])}` : undefined,
        utilization: clampPercent(used),
        resetsAt,
        ...statedPeriod(period),
    };
};

/** A quota answer's rows as allowance groups; empty where it carries no pool this reader knows. */
export const zaiUsageGroups = (payload: unknown, measuredAt: number = Date.now()): AllowanceGroup[] => {
    const limits = asRecord(asRecord(payload)?.[`data`])?.[`limits`];
    const meters = (Array.isArray(limits) ? limits : []).flatMap((entry) => meterOf(entry, measuredAt) ?? []);
    // Web tools alone say nothing of what a turn has left.
    return meters.some((meter) => meter.group === PLAN) ? allowanceGroups(meters) : [];
};

const FAILURE_MAX_CHARS = 120;

// Every refusal arrives as HTTP 200 with a code of its own, in Chinese whatever language is asked for: a missing,
// malformed, expired or unknown key (1000 to 1004), or a key whose account bought no plan (500, "当前用户不存在coding plan").
const refusalOf = (payload: unknown): string | undefined => {
    const answer = asRecord(payload);
    const code = asNumber(answer?.[`code`]);
    if (answer === undefined || (answer[`success`] !== false && (code === undefined || code === 200 || code === 0))) {
        return undefined;
    }
    if (code !== undefined && code >= 1000 && code <= 1004) {
        return "Z.ai no longer accepts this account's key";
    }
    const said = asString(answer[`msg`]);
    if (said !== undefined && /不存在\s*coding plan/i.test(said)) {
        return "this account has no GLM Coding Plan";
    }
    return said !== undefined && said.length <= FAILURE_MAX_CHARS ? said : `Z.ai answered error ${String(code ?? "with no code")}`;
};

/** One account's allowance, asked of the estate its key belongs to (`base`, any address on that host). */
export const readZaiUsage = async (input: {
    readonly apiKey: string;
    readonly base: string;
    readonly fetchFn: typeof fetch;
    readonly watch?: AnswerWatch | undefined;
}): Promise<HeadroomReading> => {
    const answer = await directCall(
        new URL(QUOTA_PATH, input.base).href,
        // The key bare, as the plan's own usage tools send it.
        { headers: { Authorization: input.apiKey, Accept: "application/json", "Accept-Language": "en-US,en" } },
        input.fetchFn,
    );
    if ("failure" in answer) {
        return { groups: [], ...answer };
    }
    const refused = refusalOf(answer.payload);
    if (refused !== undefined) {
        return { groups: [], failure: refused };
    }
    input.watch?.observe("zai:quota/limit", answer.payload);
    const groups = zaiUsageGroups(answer.payload);
    return groups.length > 0 ? { groups } : { groups, failure: "the answer carried no plan limits" };
};
