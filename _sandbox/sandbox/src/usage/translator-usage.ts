import { z } from "zod";
import type { AccountUsage, ModelCooldown, UsageWindow, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    GOOGLE_THIRD_PARTY_GATES, GoogleModelsSchema, googleBucketPeriod, googleGates, googleModelsUsage,
    isThirdPartyGooglePool, sameGates, thirdPartyGoogleAccess,
} from "./google/model-pools.js";
import { asNumber, asRecord, asString, clampPercent, readFailure, resetFromIso, statedPeriod } from "./payload.js";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { type ApiAnswer, apiCall } from "./translator-api-call.js";
import type { AnswerWatch } from "./drift/answer-vocabulary.js";
import { RETRY_HORIZON_S } from "./reset-sentences.js";

// Reader for the routed subscriptions (counterpart to claude-usage.ts); returns an AccountUsage only, storage and
// merging live elsewhere.
// Pulls via the management API's `api-call`, a credential-scoped HTTP proxy that substitutes the auth file's access
// token server-side.
// Every upstream shape is parsed defensively in both casings; a changed field costs a ring, never an exception.

export interface TranslatorAuthFile {
    readonly name?: string;
    readonly provider?: string;
    readonly email?: string;
    readonly label?: string;
    readonly auth_index?: string;
    readonly project_id?: string;
    readonly id_token?: unknown;
    // The proxy's live verdict on this credential: `unavailable` is a transient bench (routed around until
    // `next_retry_after`), `disabled` is the operator's switch; neither is persisted on disk.
    readonly unavailable?: boolean;
    readonly disabled?: boolean;
    readonly status?: string;
    readonly status_message?: string;
    readonly next_retry_after?: string;
    // When the proxy last changed this credential's state (RFC 3339): for a benched one, the instant of the bench.
    readonly updated_at?: string;
    // The proxy's benches of this credential, each scoped: `model` for one model the provider refused it on (`reason`
    // "quota" for a spent allowance), with the provider's own retry instant (RFC 3339).
    readonly cooldowns?: readonly { readonly scope?: string; readonly model_key?: string; readonly reason?: string; readonly retry_at?: string }[];
    // The prefix that pins a request to this credential alone (`<prefix>/<model>`, translator-prefixes.ts). Read off the
    // file on disk: the Management API's listing does not carry it (CLIProxyAPI 8.0.60).
    readonly prefix?: string;
}

// The credential's per-model benches for a spent allowance (TranslatorAccount.cooldowns): the provider's refusal of it on
// one model, with when the provider said to try again. One with no instant is left to the account-wide verdict. Nor is one
// ending within RETRY_HORIZON_S: the proxy benches on every 429, a throttle's too, and each such bench read as the account
// spent for its minute, flipping 27 Google accounts on Opus (2026-11-14); a spent allowance is filed with its own reset.
export const modelCooldowns = (file: TranslatorAuthFile, now: number = Date.now()): ModelCooldown[] =>
    (file.cooldowns ?? []).flatMap((cooldown) => {
        const until = cooldown.scope === "model" && cooldown.reason === "quota" ? resetFromIso(cooldown.retry_at) : undefined;
        const resting = until === undefined || until - now / 1000 <= RETRY_HORIZON_S;
        return cooldown.model_key === undefined || cooldown.model_key === "" || resting ? [] : [{ model: cooldown.model_key, until }];
    });

// Whether every bench the proxy holds on this credential is one model's: then it routes the account's other models as
// ever, and the account is not benched as a whole (2026-11-08: ten Google accounts refused on Opus read benched for
// Gemini too, until the Opus instant six days out).
const benchedPerModel = (file: TranslatorAuthFile): boolean => (file.cooldowns?.length ?? 0) > 0 && (file.cooldowns ?? []).every((cooldown) => cooldown.scope === "model");

// Longest the proxy's own words can be and still be a row's reason. Past it, `status_message` is a pasted upstream
// body — a 429's JSON, several hundred characters of it — which a column that prints the reason cannot use and a
// reader cannot act on.
const REASON_MAX_CHARS = 120;

// The proxy's sentence where it gave one worth printing: first line only, never a pasted payload. Where the proxy
// pasted the upstream body (it does for every Google refusal), the body's own `error.message` is the sentence, minus
// a "Resets in 70h35m" countdown that is stale the moment it is stored: the bench's `until` says that instead.
const coolingReason = (message: string | undefined): string | undefined => {
    const trimmed = message?.trim();
    if (trimmed?.startsWith("{") === true) {
        const lifted = readFailure(0, trimmed).replace(/\s*Resets in [\dhms]+\.?$/, "");
        return lifted === "HTTP 0" || lifted === "" ? undefined : lifted;
    }
    const line = trimmed?.split("\n")[0]?.trim();
    return line === undefined || line === "" || line.length > REASON_MAX_CHARS ? undefined : line;
};

// Where Google sends a person to confirm an account it has stopped serving (403 PERMISSION_DENIED, reason
// VALIDATION_REQUIRED): its ErrorInfo carries the page as `validation_url`, and a Help link repeats it. No wait lifts
// this, and neither does signing in to this sandbox again: only the account's owner, on that page. Read off the proxy's
// bench of a credential and off a refusal the gateway was handed (translator-gateway.ts).
export const verificationUrl = (message: string | undefined): string | undefined => {
    const trimmed = message?.trim();
    if (trimmed?.startsWith("{") !== true) {
        return undefined;
    }
    // A body that is not JSON names no verification page, and the bench still stands.
    const details = asRecord(asRecord(parseJsonOr(trimmed, undefined))?.[`error`])?.[`details`];
    for (const detail of Array.isArray(details) ? details : []) {
        const info = asRecord(detail);
        if (info?.[`reason`] !== `VALIDATION_REQUIRED`) {
            continue;
        }
        const url = asString(asRecord(info[`metadata`])?.[`validation_url`]);
        if (url?.startsWith(`https://`) === true) {
            return url;
        }
    }
    return undefined;
};

// Whether the proxy is currently routing around this file (TranslatorAccount.cooling); a bench with no retry instant is
// still a bench, and the one a wait will not lift. A bench Google wants a person for carries the page (`verify`) and
// drops the proxy's retry instant: the proxy retries on its clock, but the retry fails until somebody verifies.
export const authFileCooling = (file: TranslatorAuthFile): { until?: number; reason?: string; verify?: string } | undefined => {
    if (file.unavailable !== true && file.disabled !== true) {
        return undefined;
    }
    const verify = file.disabled === true ? undefined : verificationUrl(file.status_message);
    // Benched only on some models: each is read as that model's spent allowance (modelCooldowns), not a bench of the whole.
    if (file.disabled !== true && verify === undefined && benchedPerModel(file)) {
        return undefined;
    }
    const until = verify === undefined ? resetFromIso(file.next_retry_after) : undefined;
    const reason = coolingReason(file.status_message) ?? (file.disabled === true ? "disabled in the translator" : undefined);
    return { ...(until === undefined ? {} : { until }), ...(reason === undefined ? {} : { reason }), ...(verify === undefined ? {} : { verify }) };
};


// Codex sends resets as numbers (epoch instant or relative offset); other providers send ISO-8601 (resetFromIso,
// payload.ts).
const resetSeconds = (absolute: unknown, relative: unknown, measuredAt: number): number | undefined => {
    const direct = asNumber(absolute);
    if (direct !== undefined) {
        // Accepts milliseconds as well as epoch seconds, so a unit change cannot land a reset far in the future.
        return Math.floor(direct > 10_000_000_000 ? direct / 1000 : direct);
    }
    const after = asNumber(relative);
    return after === undefined ? undefined : Math.floor(measuredAt / 1000 + after);
};

const codexWindowKind = (seconds: number | undefined, fallback: "primary" | "secondary"): "five_hour" | "seven_day" | "monthly" => {
    if (seconds === 18_000) {
        return "five_hour";
    }
    if (seconds !== undefined && seconds >= 28 * 24 * 60 * 60) {
        return "monthly";
    }
    if (seconds === 604_800) {
        return "seven_day";
    }
    // Missing duration falls back to the window's position, primary or secondary.
    return fallback === "primary" ? "five_hour" : "seven_day";
};

const codexWindowLabel = (group: string | undefined, kind: "five_hour" | "seven_day" | "monthly"): string | undefined => {
    if (group === undefined && kind !== "monthly") {
        // No label for the two ordinary pools; the UI already names them.
        return undefined;
    }
    const period = kind === "five_hour" ? "5-hour" : kind === "seven_day" ? "Weekly" : "Monthly";
    return group === undefined ? `${period} · all models` : `${group} · ${period}`;
};

// `rate_limit` is one undivided allowance every model spends. `code_review_rate_limit` and `additional_rate_limits` are
// named features shown but never binding.
const appendCodexLimit = (
    windows: UsageWindow[],
    value: unknown,
    measuredAt: number,
    group: string | undefined,
    keyPrefix: string,
    gates: WindowGates,
): void => {
    const limit = asRecord(value);
    if (limit === undefined) {
        return;
    }
    const exhausted = limit[`limit_reached`] === true || limit[`limitReached`] === true || limit[`allowed`] === false;
    for (const position of ["primary", "secondary"] as const) {
        const reading = asRecord(limit[`${position}_window`] ?? limit[`${position}Window`]);
        if (reading === undefined) {
            continue;
        }
        const used = asNumber(reading[`used_percent`] ?? reading[`usedPercent`]) ?? (exhausted ? 100 : undefined);
        if (used === undefined) {
            continue;
        }
        const duration = asNumber(reading[`limit_window_seconds`] ?? reading[`limitWindowSeconds`]);
        const kind = codexWindowKind(duration, position);
        const label = codexWindowLabel(group, kind);
        const resetsAt = resetSeconds(
            reading[`reset_at`] ?? reading[`resetAt`],
            reading[`reset_after_seconds`] ?? reading[`resetAfterSeconds`],
            measuredAt,
        );
        windows.push({
            kind: group === undefined ? kind : `${keyPrefix}:${kind}`,
            ...(label === undefined ? {} : { label }),
            utilization: clampPercent(used),
            ...(resetsAt === undefined ? {} : { resetsAt }),
            ...statedPeriod(duration),
            gates,
        });
    }
};

// Models the plan will not serve right now, each as its own pool. Without these an account reads only its plan pool,
// which is gated `all` and says nothing about entitlement: a ChatGPT plan sitting at 2% of a monthly allowance still
// refuses a model its seat has no credits for, and a ring drawn off that 2% offers headroom the turn cannot spend.
// `entitlement:` rather than `model:`, since this is not a metered slice of the plan and must not be labelled as one.
const appendCodexModelUsage = (windows: UsageWindow[], value: unknown): void => {
    const models = asRecord(value);
    if (models === undefined) {
        return;
    }
    for (const [model, entry] of Object.entries(models)) {
        const reading = asRecord(entry);
        // Only an explicit `false`: a model the payload says nothing about is one this reader knows nothing about.
        if (reading === undefined || (reading[`available`] !== false && reading[`isAvailable`] !== false)) {
            continue;
        }
        const resetsAt = resetFromIso(reading[`available_at`] ?? reading[`availableAt`]);
        windows.push({
            kind: `entitlement:${model}`,
            label: model,
            // The vocabulary every surface already reads as "this cannot run"; the plan publishes no figure of its own.
            utilization: 100,
            ...(resetsAt === undefined ? {} : { resetsAt }),
            gates: { models: [model] },
        });
    }
};

// The plan's named extra allowances (a metered feature, a pilot). Shown under the plan's own name for each, gated
// `none`: they are visible to the account and never bind a turn.
const appendCodexAdditional = (windows: UsageWindow[], value: unknown, measuredAt: number): void => {
    if (!Array.isArray(value)) {
        return;
    }
    for (const [index, item] of value.entries()) {
        const entry = asRecord(item);
        if (entry === undefined) {
            continue;
        }
        const name = asString(entry[`limit_name`] ?? entry[`limitName`] ?? entry[`metered_feature`] ?? entry[`meteredFeature`]) ?? `Additional limit`;
        appendCodexLimit(windows, entry[`rate_limit`] ?? entry[`rateLimit`], measuredAt, name, `additional-${index + 1}`, "none");
    }
};

/* WHETHER PAID CREDITS STAND BEHIND THE PLAN. A ChatGPT workspace holding credits keeps serving once its plan pool reads
   100% and `limit_reached`: the turn is billed to the credits. That is money, not allowance, and spending it is the
   owner's choice (as with Claude's extra usage and Antigravity's credits): the pool stays spent, and the reading says
   `paidCredits` so an answered turn past it is not taken for proof of room (contradictions.ts). Until 2026-12-13 those
   answers did exactly that, reopening a Team account every few minutes and billing its turns to the credits unasked.
   An overage or spend cap already reached means nothing more can be billed. Snake case off the usage endpoint, camel
   case off the app-server's snapshot. */
// Each flag read alone: a field of another shape is a flag not raised, never a reason to drop the rest.
const flag = z.boolean().optional().catch(undefined);
const CodexCreditsSchema = z.looseObject({
    credits: z
        .looseObject({ has_credits: flag, hasCredits: flag, unlimited: flag, overage_limit_reached: flag })
        .nullish()
        .catch(undefined),
    spend_control: z.looseObject({ reached: flag }).nullish().catch(undefined),
});

const holdsPaidCredits = (payload: unknown): boolean => {
    const read = CodexCreditsSchema.safeParse(payload);
    if (!read.success) {
        return false;
    }
    const { credits, spend_control: spendControl } = read.data;
    const funded = credits?.has_credits === true || credits?.hasCredits === true || credits?.unlimited === true;
    const capped = credits?.overage_limit_reached === true || spendControl?.reached === true;
    return funded && !capped;
};

const withCredits = (windows: UsageWindow[], measuredAt: number, payload: unknown): AccountUsage =>
    holdsPaidCredits(payload) ? { windows, measuredAt, paidCredits: true } : { windows, measuredAt };

export const codexUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    if (body === undefined) {
        return undefined;
    }
    const windows: UsageWindow[] = [];
    appendCodexLimit(windows, body[`rate_limit`] ?? body[`rateLimit`], measuredAt, undefined, "codex", "all");
    appendCodexModelUsage(windows, body[`model_usage`] ?? body[`modelUsage`]);
    appendCodexLimit(windows, body[`code_review_rate_limit`] ?? body[`codeReviewRateLimit`], measuredAt, "Code review", "code-review", "none");
    appendCodexAdditional(windows, body[`additional_rate_limits`] ?? body[`additionalRateLimits`], measuredAt);
    return windows.length === 0 ? undefined : withCredits(windows, measuredAt, body);
};

// Maps the app-server's `account/rateLimits/updated` snapshot (camelCase, minutes) onto the same windows a pulled
// reading uses.
export const codexUsageFromRateLimits = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const snapshot = asRecord(payload);
    if (snapshot === undefined) {
        return undefined;
    }
    const windows: UsageWindow[] = [];
    for (const position of ["primary", "secondary"] as const) {
        const reading = asRecord(snapshot[position]);
        const used = asNumber(reading?.[`usedPercent`] ?? reading?.[`used_percent`]);
        if (reading === undefined || used === undefined) {
            continue;
        }
        const minutes = asNumber(reading[`windowDurationMins`] ?? reading[`window_duration_mins`] ?? reading[`windowMinutes`]);
        const kind = codexWindowKind(minutes === undefined ? undefined : minutes * 60, position);
        const resetsAt = resetSeconds(reading[`resetsAt`] ?? reading[`resets_at`], undefined, measuredAt);
        windows.push({ kind, utilization: clampPercent(used), ...(resetsAt === undefined ? {} : { resetsAt }), ...statedPeriod(minutes, 60), gates: "all" });
    }
    return windows.length === 0 ? undefined : withCredits(windows, measuredAt, snapshot);
};

export const geminiUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    const groups = body?.[`groups`];
    if (!Array.isArray(groups)) {
        return undefined;
    }
    const windows: UsageWindow[] = [];
    for (const [groupIndex, item] of groups.entries()) {
        const group = asRecord(item);
        if (group === undefined || !Array.isArray(group[`buckets`])) {
            continue;
        }
        const groupName = asString(group[`displayName`] ?? group[`display_name`]) ?? `Google quota ${groupIndex + 1}`;
        for (const [bucketIndex, bucketItem] of group[`buckets`].entries()) {
            const bucket = asRecord(bucketItem);
            if (bucket === undefined) {
                continue;
            }
            const remainingRaw = bucket[`remainingFraction`] ?? bucket[`remaining_fraction`];
            const remainingNumber = asNumber(remainingRaw);
            if (remainingNumber === undefined) {
                continue;
            }
            // A trailing `%` string is on a 0..100 scale; every other reading is a 0..1 fraction, normalized before the
            // utilization inversion.
            const remaining = typeof remainingRaw === "string" && remainingRaw.trim().endsWith("%") ? remainingNumber / 100 : remainingNumber;
            const bucketName = asString(bucket[`displayName`] ?? bucket[`display_name`]);
            const bucketId = asString(bucket[`bucketId`] ?? bucket[`bucket_id`]) ?? `${groupIndex + 1}-${bucketIndex + 1}`;
            const resetsAt = resetFromIso(bucket[`resetTime`] ?? bucket[`reset_time`]);
            windows.push({
                kind: `google:${bucketId}`,
                label: bucketName === undefined || bucketName === groupName ? groupName : `${groupName} · ${bucketName}`,
                utilization: clampPercent((1 - remaining) * 100),
                ...(resetsAt === undefined ? {} : { resetsAt }),
                ...googleBucketPeriod(asString(bucket[`window`]), bucketId, bucketName),
                gates: googleGates(groupName, bucketName, bucketId),
            });
        }
    }
    return windows.length === 0 ? undefined : { windows, measuredAt };
};

// Kimi Code's own OAuth token reads `/coding/v1/usages` directly, the same door the vendor's CLI uses. `usage` is the
// weekly plan pool; each `limits[]` entry is a shorter throttle inside it, both as decimal-string counts.
const KIMI_UNIT_SECONDS: Record<string, number> = {
    TIME_UNIT_MINUTE: 60,
    TIME_UNIT_HOUR: 3_600,
    TIME_UNIT_DAY: 86_400,
    TIME_UNIT_WEEK: 604_800,
};

// Window length in seconds from the platform's enum; an unrecognized shape only costs the pool its name below.
const kimiWindowSeconds = (value: unknown): number | undefined => {
    const window = asRecord(value);
    const unit = KIMI_UNIT_SECONDS[asString(window?.[`timeUnit`]) ?? ``];
    const duration = asNumber(window?.[`duration`]);
    return unit === undefined || duration === undefined ? undefined : unit * duration;
};

// 5-hour and 7-day map to the shared kinds (WINDOW_NAMES, usageStatus.ts) so a Kimi meter reads beside a Claude one.
// Anything else keeps a namespaced kind and states its length.
const kimiWindowKind = (seconds: number | undefined): { kind: string; label?: string } => {
    if (seconds === 18_000) {
        return { kind: "five_hour" };
    }
    if (seconds === 604_800) {
        return { kind: "seven_day" };
    }
    if (seconds === undefined) {
        return { kind: "kimi:window", label: "Throttle" };
    }
    const [size, unit] =
        seconds % 86_400 === 0 ? [seconds / 86_400, "day"] : seconds % 3_600 === 0 ? [seconds / 3_600, "hour"] : [Math.round(seconds / 60), "minute"];
    return { kind: `kimi:${String(seconds)}s`, label: `${String(size)}-${unit} window` };
};

const appendKimiPool = (windows: UsageWindow[], value: unknown, seconds: number | undefined): void => {
    const pool = asRecord(value);
    const used = asNumber(pool?.[`used`]);
    const limit = asNumber(pool?.[`limit`]);
    // A zero limit means unmetered, not spent; dividing by it would read as permanently exhausted.
    if (used === undefined || limit === undefined || limit <= 0) {
        return;
    }
    const { kind, label } = kimiWindowKind(seconds);
    // Preserve the first limits entry for each window length.
    if (windows.some((window) => window.kind === kind)) {
        return;
    }
    const resetsAt = resetFromIso(pool?.[`resetTime`]);
    // One undivided plan: the pool and every throttle inside it gate every model.
    windows.push({
        kind,
        ...(label === undefined ? {} : { label }),
        utilization: clampPercent((used / limit) * 100),
        ...(resetsAt === undefined ? {} : { resetsAt }),
        ...statedPeriod(seconds),
        gates: "all",
    });
};

export const kimiUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    if (body === undefined) {
        return undefined;
    }
    const windows: UsageWindow[] = [];
    // The plan pool has no window in the payload; it is the weekly one the subscription is sold by.
    appendKimiPool(windows, body[`usage`], 604_800);
    for (const entry of Array.isArray(body[`limits`]) ? body[`limits`] : []) {
        const limit = asRecord(entry);
        appendKimiPool(windows, limit?.[`detail`], kimiWindowSeconds(limit?.[`window`]));
    }
    return windows.length === 0 ? undefined : { windows, measuredAt };
};

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
// The same service at each host; the first is the one Google points at.
export const GOOGLE_HOSTS = [
    "https://daily-cloudcode-pa.googleapis.com/v1internal",
    "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal",
    "https://cloudcode-pa.googleapis.com/v1internal",
] as const;
export const GOOGLE_USER_AGENT = "antigravity/cli/1.0.13 (aidev_client; os_type=darwin; arch=arm64)";

/** One quota read: the reading, or the provider's reason there is none. */
export type TranslatorUsageRead = { readonly usage: AccountUsage } | { readonly failure: string };

// The same "no pools in it" for every provider, so a changed payload shape reads as a failure with words, not silence.
const NO_POOLS = "the answer carried no plan limits";

const usageOr = (answer: ApiAnswer, parse: (payload: unknown) => AccountUsage | undefined): TranslatorUsageRead => {
    if ("failure" in answer) {
        return answer;
    }
    const usage = parse(answer.payload);
    return usage === undefined ? { failure: NO_POOLS } : { usage };
};

interface GoogleRead {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
    readonly authIndex: string;
    readonly project: string;
    readonly signal: AbortSignal;
    readonly measuredAt: number;
    readonly watch?: AnswerWatch | undefined;
}

const failedRead = (error: Error | undefined) => ({
    failure: error?.name === "TimeoutError" ? "the provider did not answer in time" : "the translator did not answer",
});

// Google's preferred host goes first. Keep its failure if no host answers with a usable payload.
const googleRead = async <T>(
    read: GoogleRead,
    method: "retrieveUserQuotaSummary" | "fetchAvailableModels",
    parse: (payload: JsonValue) => T | undefined,
): Promise<{ readonly value: T } | { readonly failure: string }> => {
    let refused: { readonly failure: string } | undefined;
    for (const host of GOOGLE_HOSTS) {
        const answer = await apiCall({
            ...read,
            url: `${host}:${method}`,
            endpoint: `gemini:${method}`,
            method: "POST",
            header: {
                Authorization: "Bearer $TOKEN$",
                "Content-Type": "application/json",
                "User-Agent": GOOGLE_USER_AGENT,
            },
            data: JSON.stringify({ project: read.project }),
        }).catch(() => failedRead(read.signal.reason instanceof Error ? read.signal.reason : undefined));
        if ("payload" in answer) {
            const value = parse(answer.payload);
            if (value !== undefined) {
                return { value };
            }
        }
        refused ??= "failure" in answer ? answer : { failure: NO_POOLS };
    }
    return refused ?? { failure: NO_POOLS };
};

// Points apart two of Google's own figures for one pool may be and still be the same reading taken moments apart.
const SOURCES_AGREE_WITHIN = 10;

// Where the summary and the per-model view both name a family's pool, they are two readings of one allowance: a gap
// between them means one is being read wrong, or one of them changed what it reports.
const compareSources = (summary: readonly UsageWindow[], perModel: readonly UsageWindow[], watch: AnswerWatch | undefined): void => {
    for (const pool of perModel) {
        const named = summary.find((window) => window.gates !== "all" && window.gates !== "none" && sameGates(window.gates, pool.gates));
        if (named !== undefined && Math.abs(named.utilization - pool.utilization) > SOURCES_AGREE_WITHIN) {
            watch?.disagree("gemini:quota-sources", pool.label ?? pool.kind, [named.utilization, pool.utilization]);
        }
    }
};

// The summary can report full third-party buckets while the same account's model list marks Claude disabled (Paid Pro).
// Ask both endpoints on every read. The model list confirms access and fills in quota for families missing from the summary.
const readGoogleUsage = async (read: GoogleRead): Promise<TranslatorUsageRead> => {
    const [summary, modelList] = await Promise.all([
        googleRead(read, "retrieveUserQuotaSummary", (payload) => geminiUsageFromPayload(payload, read.measuredAt)),
        googleRead(read, "fetchAvailableModels", (payload) => GoogleModelsSchema.safeParse(payload).data),
    ]);
    const models = "value" in modelList ? modelList.value : undefined;
    const access = models === undefined ? undefined : thirdPartyGoogleAccess(models);
    const named = ("value" in summary ? summary.value.windows : []).filter((window) => access === true || !isThirdPartyGooglePool(window));
    const perModel = models === undefined ? [] : (googleModelsUsage(models, read.measuredAt)?.windows ?? []);
    compareSources(named, perModel, read.watch);
    const filled = perModel.filter((pool) => !named.some((window) => window.gates === "all" || sameGates(window.gates, pool.gates)));
    const usage: AccountUsage = { windows: [...named, ...filled], measuredAt: read.measuredAt };
    if (access !== undefined) {
        usage.unavailableModels = access ? "none" : GOOGLE_THIRD_PARTY_GATES;
    }
    if (usage.windows.length > 0 || usage.unavailableModels !== undefined) {
        return { usage };
    }
    return "failure" in summary ? summary : "failure" in modelList ? modelList : { failure: NO_POOLS };
};

const codexAccountId = (file: TranslatorAuthFile): string | undefined => {
    const token = asRecord(file.id_token);
    const authInfo = asRecord(token?.[`https://api.openai.com/auth`]) ?? token;
    return asString(authInfo?.[`chatgpt_account_id`] ?? authInfo?.[`chatgptAccountId`]);
};

export const fetchTranslatorUsage = async (params: {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
    readonly provider: KeyedProvider;
    readonly file: TranslatorAuthFile;
    readonly watch?: AnswerWatch | undefined;
}): Promise<TranslatorUsageRead> => {
    // A provider `reportsPlanLimits` rejects never enters the refresh path (readableFiles); said anyway, not assumed.
    const authIndex = asString(params.file.auth_index);
    if (authIndex === undefined || !reportsPlanLimits(params.provider)) {
        return { failure: "this provider publishes no plan limits to read" };
    }
    const measuredAt = Date.now();
    const signal = AbortSignal.timeout(10_000);
    try {
        if (params.provider === "codex") {
            const accountId = codexAccountId(params.file);
            const answer = await apiCall({
                ...params,
                authIndex,
                url: CODEX_USAGE_URL,
                endpoint: "codex:wham/usage",
                method: "GET",
                header: {
                    Authorization: "Bearer $TOKEN$",
                    "Content-Type": "application/json",
                    "User-Agent": "codex_cli_rs/0.76.0 (Debian 13.0.0; x86_64) WindowsTerminal",
                    ...(accountId === undefined ? {} : { "Chatgpt-Account-Id": accountId }),
                },
                signal,
            });
            return usageOr(answer, (payload) => codexUsageFromPayload(payload, measuredAt));
        }

        if (params.provider === "kimi") {
            const answer = await apiCall({
                ...params,
                authIndex,
                url: KIMI_USAGE_URL,
                endpoint: "kimi:usages",
                method: "GET",
                header: { Authorization: "Bearer $TOKEN$", Accept: "application/json" },
                signal,
            });
            return usageOr(answer, (payload) => kimiUsageFromPayload(payload, measuredAt));
        }

        const project = asString(params.file.project_id);
        if (project === undefined) {
            return { failure: "no Antigravity project on this Google account" };
        }
        return await readGoogleUsage({ ...params, authIndex, project, signal, measuredAt });
    } catch (error) {
        // Quota is an enhancement to the connection list, never a reason to hide the account itself; but a read that
        // throws the same way every sweep is still a number that stopped moving, so it says so.
        return failedRead(error instanceof Error ? error : undefined);
    }
};
