import { retryAfterMs } from "@intentic/base/async";
import { allowanceGroups, type GroupSpec, idWords, type MeterSpec, type ModelRef, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AllowanceGroup, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { isOrgDisabledText } from "../../../engines/failure-sentences.js";
import { type ClaudeStore, ensureFreshToken } from "./claude-credentials.js";
import type { HeadroomSource } from "../../../usage/headroom.js";
import type { AnswerWatch } from "../../../usage/drift/answer-vocabulary.js";
import { parseJsonOr } from "@intentic/base/json";
import { asNumber, asRecord, asString, clampPercent, readFailure, resetFromIso, statedPeriod } from "../../../usage/payload.js";

// Reader for native Claude accounts (translator-usage.ts's counterpart): reads the same OAuth endpoint claude.ai and
// Claude Code's /usage use, so numbers match. Not the SDK's usage-control request (null for an env token) or the
// stream's rate_limit_event (one window only); also read for idle accounts, since pools are account-wide.

const USAGE_ENDPOINT = "https://api.anthropic.com/api/oauth/usage";

const FIVE_HOURS_S = 5 * 3_600;
const WEEK_S = 7 * 86_400;
const MONTH_S = 30 * 86_400;

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };

// Two unscoped kinds belong directly to the plan's shared windows (`plan:5h`, `plan:7d`). A scoped entry narrows the
// plan (model slice) or lives in a group of its own (surface slice); an unrecognised kind keeps its own id inside `plan`.
const SHARED_PERIODS: Record<string, number> = { session: FIVE_HOURS_S, weekly_all: WEEK_S };

// How long each pool runs, by the period the endpoint's own key for it names: `session` and `five_hour` the five-hour
// window, `weekly_*` and `seven_day*` the week (a model's or a surface's slice included, which the rest of its entry
// names only by its scope: "Fable"), `monthly_*` a month, taken as the 30 days ChatGPT states for its own. A key naming
// none states nothing unless Claude's slice semantics say otherwise.
const KEY_PERIODS: readonly (readonly [prefix: string, seconds: number])[] = [
    ["session", FIVE_HOURS_S],
    ["five_hour", FIVE_HOURS_S],
    ["weekly", WEEK_S],
    ["seven_day", WEEK_S],
    ["monthly", MONTH_S],
];
const keyPeriod = (key: string | undefined): number | undefined =>
    KEY_PERIODS.find(([prefix]) => key === prefix || key?.startsWith(`${prefix}_`) === true)?.[1];

// A scope's display name; accepts both a bare string and the object shape the endpoint sends today (see payload.ts).
const scopeName = (scope: Record<string, unknown> | undefined, key: string): string | undefined => {
    const value = scope?.[key];
    const named = asRecord(value);
    return asString(value) ?? asString(named?.[`display_name`] ?? named?.[`displayName`]);
};

// Which group and window a `limits` entry belongs to, and how long it runs: by its `kind`, else by its `group` ("session", "weekly").
const limitMeter = (limit: Record<string, unknown>, percent: number): MeterSpec => {
    const kind = asString(limit[`kind`]);
    const keySeconds = keyPeriod(kind) ?? keyPeriod(asString(limit[`group`]));
    const resetsAt = resetFromIso(limit[`resets_at`] ?? limit[`resetsAt`]);
    const base = {
        utilization: clampPercent(percent),
        resetsAt,
        // Whole percents in both spellings (`percent: 100`, `utilization: 100.0`), and an account read at 100 has been
        // seen serving turns for hours after; the serviceability rule reads such a pool as at the line, not spent.
        rounded: true,
    };
    const scope = asRecord(limit[`scope`]);
    const model = scopeName(scope, `model`);
    const surface = scopeName(scope, `surface`);
    if (model !== undefined) {
        return {
            ...base,
            group: PLAN,
            label: surface === undefined ? model : `${model} · ${surface}`,
            gates: { models: [model] },
            // Claude's model slices are weekly even when neither `kind` nor `group` spells it out, as legacyWindowId assumes.
            ...statedPeriod(keySeconds ?? WEEK_S),
        };
    }
    if (surface !== undefined) {
        return {
            ...base,
            group: { id: `surface:${idWords(surface)}`, label: surface, gates: "none" },
            label: surface,
            ...statedPeriod(keySeconds ?? WEEK_S),
        };
    }
    const sharedSeconds = kind === undefined ? undefined : SHARED_PERIODS[kind];
    if (sharedSeconds !== undefined) {
        return { ...base, group: PLAN, ...statedPeriod(sharedSeconds) };
    }
    // Unrecognised pool keeps its kind inside `plan` rather than folding into a neighbour; unscoped, so it gates everything.
    return {
        ...base,
        group: PLAN,
        id: `${PLAN_GROUP}:${idWords(kind ?? `unknown`) || `unknown`}`,
        ...statedPeriod(keySeconds),
    };
};

// severity/is_active are dropped: which pool binds follows from percentages (bindingWindow), and severity bands are set
// once here, the same threshold for every provider.
const metersFromLimits = (limits: unknown): MeterSpec[] => {
    const meters: MeterSpec[] = [];
    for (const entry of Array.isArray(limits) ? limits : []) {
        const limit = asRecord(entry);
        const percent = asNumber(limit?.[`percent`]);
        if (limit === undefined || percent === undefined) {
            continue;
        }
        meters.push(limitMeter(limit, percent));
    }
    return meters;
};

// Fallback only when `limits` says nothing, never merged: the two spellings aren't matchable, so merging would
// double-count. extra_usage is excluded: a credit balance, not a plan pool, would skew who reads as spent.
const NOT_A_POOL = new Set([`extra_usage`]);

// What the flat keys gate: the two plan pools gate every model, the two published per-model keys gate their tier;
// everything else under a flat key is shown in its own non-binding group.
const FLAT_GATES: Record<string, WindowGates> = {
    five_hour: "all",
    seven_day: "all",
    seven_day_opus: { models: ["opus"] },
    seven_day_sonnet: { models: ["sonnet"] },
};

const metersFromPools = (body: Record<string, unknown>): MeterSpec[] => {
    const meters: MeterSpec[] = [];
    for (const [kind, value] of Object.entries(body)) {
        const reading = asRecord(value);
        const utilization = asNumber(reading?.[`utilization`]);
        if (reading === undefined || utilization === undefined || NOT_A_POOL.has(kind)) {
            continue;
        }
        const resetsAt = resetFromIso(reading[`resets_at`] ?? reading[`resetsAt`]);
        const gates = FLAT_GATES[kind];
        const base = {
            utilization: clampPercent(utilization),
            resetsAt,
            ...statedPeriod(keyPeriod(kind)),
            rounded: true,
        };
        meters.push(
            gates === undefined
                ? { ...base, group: { id: kind, gates: "none" }, id: kind }
                : { ...base, group: PLAN, gates },
        );
    }
    return meters;
};

export const claudeUsageGroups = (payload: unknown): AllowanceGroup[] => {
    const body = asRecord(payload);
    if (body === undefined) {
        return [];
    }
    const listed = metersFromLimits(body[`limits`]);
    return allowanceGroups(listed.length > 0 ? listed : metersFromPools(body));
};

export interface ClaudeUsageReading {
    readonly groups: AllowanceGroup[];
    // Endpoint's own stay-away on a 429, in ms; the one failure a caller must not treat as just "no reading".
    readonly retryAfterMs?: number;
    // Why there is no reading, in the endpoint's own words where it gave some; absent on success.
    readonly failure?: string;
}

// Stay-away for a 429 whose retry-after says nothing usable (absent, malformed, or `0`, which this endpoint does send).
// Without it a rate-limited account is retried by every trigger, which is what keeps the endpoint's budget spent.
export const RATE_LIMIT_PARK_MS = 10 * 60_000;

// How long a 429 from this endpoint asks to be left alone for. Shared with claude-limit-reset.ts, which reads the same
// URL: two readers that disagree about a stay-away are two readers spending one budget.
export const rateLimitParkMs = (response: Response): number => {
    // Seconds or a date; nothing usable, or a stay-away already over, falls back to the park rather than to an
    // immediate retry.
    const asked = retryAfterMs(response.headers);
    return asked !== undefined && asked > 0 ? asked : RATE_LIMIT_PARK_MS;
};

// Best-effort: every failure reads as "no reading" (caller keeps the last one) and says why, and a 429 always carries a
// stay-away for the sweep to honour.
// `watch` is told each answer (drift/answer-vocabulary.ts), so one that changed what it is made of is noticed.
export const readClaudeUsage = async (oauthToken: string, fetchFn: typeof fetch, timeoutMs = 10_000, watch?: AnswerWatch): Promise<ClaudeUsageReading> => {
    try {
        const response = await fetchFn(USAGE_ENDPOINT, {
            headers: { Authorization: `Bearer ${oauthToken}`, "anthropic-beta": "oauth-2025-04-20" },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 429) {
            return { groups: [], retryAfterMs: rateLimitParkMs(response) };
        }
        if (!response.ok) {
            return { groups: [], failure: readFailure(response.status, await response.text()) };
        }
        const answer = parseJsonOr(await response.text(), null);
        watch?.observe("claude:oauth/usage", answer);
        return { groups: claudeUsageGroups(answer) };
    } catch (error) {
        return { groups: [], failure: error instanceof Error && error.name === "TimeoutError" ? "the provider did not answer in time" : "the read failed" };
    }
};

// Claude half of the headroom service: one target per connected account, reading the endpoint above on its own token.
// Since headroom is a fact about the account, not this sandbox's turns, the service polls idle accounts too.

// Shorter than a turn's read: a page may be waiting, so a slow endpoint costs freshness, not the answer.
const READ_TIMEOUT_MS = 8_000;

// This endpoint budgets reads per account, and every turn start and account list asks for one: at the service's own
// 60-second freshness that is a read a minute per account, which earns the 429 that freezes the number it asked for.
const BACKGROUND_FLOOR_MS = 5 * 60_000;

// `models` is what an account serves, where the catalog can say: a reading is checked against it (headroom.ts `served`).
// `seatHint` hears each account whose read was refused in words that may mean its organisation switched Claude Code off
// (isOrgDisabledText), on every such read: the seat check rations its own probe (claude-seat-check.ts `hinted`).
export const claudeHeadroomSource = (
    store: ClaudeStore,
    fetchFn: typeof fetch = fetch,
    models?: (accountId: string) => Promise<readonly ModelRef[]>,
    watch?: AnswerWatch,
    seatHint?: (accountId: string) => void,
): HeadroomSource => ({
    targets: async () =>
        (await store.list())
            // Revoked credential can't read anything; asking would only mint a 401 per sweep.
            .filter((account) => account.needsReauth !== true)
            .map((account) => ({
                key: account.id,
                provider: "claude",
                minAgeMs: BACKGROUND_FLOOR_MS,
                // The endpoint lists every pool the account has on each read.
                whole: true,
                served: async () => (models === undefined ? [] : models(account.id)),
                read: async () => {
                    const token = await ensureFreshToken(store, account.id);
                    if (token === undefined) {
                        return { groups: [], failure: "the sign-in could not be refreshed" };
                    }
                    const reading = await readClaudeUsage(token, fetchFn, READ_TIMEOUT_MS, watch);
                    if (reading.failure !== undefined && isOrgDisabledText(reading.failure)) {
                        seatHint?.(account.id);
                    }
                    return reading;
                },
            })),
});
