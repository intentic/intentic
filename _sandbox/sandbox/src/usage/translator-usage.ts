import { z } from "zod";
import type { AccountUsage, AllowanceGroup, ModelCooldown, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    allowanceGroups,
    type GroupSpec,
    idWords,
    type MeterSpec,
    PLAN_GROUP,
    placedWindows,
    windowPeriod,
    windowsOf,
} from "@intentic/sandbox-contract/models/plan-pools";
import {
    disabledGoogleModels,
    GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GATES,
    GoogleModelsSchema,
    googleModelsUsage,
    isThirdPartyGooglePool,
    retiredGoogleModels,
    THIRD_PARTY_GROUP,
    thirdPartyGoogleAccess,
} from "./google/model-pools.js";
import { asNumber, asRecord, asString, clampPercent, readFailure, resetFromIso, statedPeriod } from "./payload.js";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { type ApiAnswer, apiCall } from "./translator-api-call.js";
import { geminiUsageFromPayload } from "./google/quota-summary.js";
import { grokHeaders, readGrokUsage } from "./grok/grok-usage.js";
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

// How lately the proxy must have worked on an expired credential to be renewing it: it tries again five minutes after a
// renewal that failed (CLIProxyAPI refreshFailureBackoff) and stamps `updated_at` at each try.
const RENEWING_MS = 6 * 60_000;

// Whether the proxy lists this credential unavailable only because its access token ran out and a new one is on its way.
// It gives no retry instant and no reason but "token expired", where a dead sign-in says "unauthorized". Read as a bench
// no wait lifts, a Kimi sign-in renewing itself told its owner to connect it again (2026-12-28).
const renewing = (file: TranslatorAuthFile, now: number): boolean => {
    const said = file.status_message?.trim().toLowerCase() ?? "";
    const unexplained = (said === "" || said === "token expired") && file.next_retry_after === undefined && (file.cooldowns?.length ?? 0) === 0;
    return file.disabled !== true && unexplained && now - Date.parse(file.updated_at ?? "") < RENEWING_MS;
};

// Whether the proxy is currently routing around this file (TranslatorAccount.cooling); a bench with no retry instant is
// still a bench, and the one a wait will not lift. A bench Google wants a person for carries the page (`verify`) and
// drops the proxy's retry instant: the proxy retries on its clock, but the retry fails until somebody verifies.
export const authFileCooling = (file: TranslatorAuthFile, now: number = Date.now()): { until?: number; reason?: string; verify?: string } | undefined => {
    if ((file.unavailable !== true && file.disabled !== true) || renewing(file, now)) {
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

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
const CODE_REVIEW_GROUP: GroupSpec = { id: "code-review", label: "Code review", gates: "none" };

const codexPeriodKind = (seconds: number | undefined): "5-hour" | "Weekly" | "Monthly" | undefined => {
    if (seconds === 18_000) {
        return "5-hour";
    }
    if (seconds !== undefined && seconds >= 28 * 24 * 60 * 60) {
        return "Monthly";
    }
    if (seconds === 604_800) {
        return "Weekly";
    }
    return undefined;
};

const codexWindowLabel = (group: GroupSpec, seconds: number | undefined): string | undefined => {
    const period = codexPeriodKind(seconds);
    if (group.id === PLAN_GROUP) {
        // No label for the two ordinary plan pools; the UI already names them.
        return period === "Monthly" ? "Monthly · all models" : undefined;
    }
    const name = group.label ?? group.id;
    return period === undefined ? name : `${name} · ${period}`;
};

// `rate_limit` is one undivided allowance every model spends (`plan`). `code_review_rate_limit` and
// `additional_rate_limits` are named features shown in their own non-binding groups.
const appendCodexLimit = (meters: MeterSpec[], value: unknown, measuredAt: number, group: GroupSpec): void => {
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
        const period = statedPeriod(duration);
        const label = codexWindowLabel(group, period.periodSeconds);
        const resetsAt = resetSeconds(
            reading[`reset_at`] ?? reading[`resetAt`],
            reading[`reset_after_seconds`] ?? reading[`resetAfterSeconds`],
            measuredAt,
        );
        meters.push({
            group,
            // A window with no stated duration gets no periodSeconds and keeps its position in its id rather than guessing.
            id: period.periodSeconds === undefined ? `${group.id}:${position}` : undefined,
            label,
            utilization: clampPercent(used),
            resetsAt,
            ...period,
        });
    }
};

// Models the plan will not serve right now, each as its own group (`entitlement:<model>`). Without these an account reads
// only its plan group, which is gated `all` and says nothing about entitlement: a ChatGPT plan sitting at 2% of a monthly
// allowance still refuses a model its seat has no credits for, and a ring drawn off that 2% offers headroom the turn
// cannot spend.
const appendCodexModelUsage = (meters: MeterSpec[], value: unknown): void => {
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
        const id = `entitlement:${model}`;
        meters.push({
            group: { id, label: model, gates: { models: [model] } },
            id,
            label: model,
            // The vocabulary every surface already reads as "this cannot run"; the plan publishes no figure of its own.
            utilization: 100,
            ...(resetsAt === undefined ? {} : { resetsAt }),
        });
    }
};

// The plan's named extra allowances (a metered feature, a pilot). Shown in a group under the plan's own name for each,
// gated `none`: they are visible to the account and never bind a turn.
const appendCodexAdditional = (meters: MeterSpec[], value: unknown, measuredAt: number): void => {
    if (!Array.isArray(value)) {
        return;
    }
    for (const [index, item] of value.entries()) {
        const entry = asRecord(item);
        if (entry === undefined) {
            continue;
        }
        const name = asString(entry[`limit_name`] ?? entry[`limitName`] ?? entry[`metered_feature`] ?? entry[`meteredFeature`]) ?? `Additional limit`;
        const slug = idWords(name) || `limit-${index + 1}`;
        appendCodexLimit(meters, entry[`rate_limit`] ?? entry[`rateLimit`], measuredAt, { id: `additional:${slug}`, label: name, gates: "none" });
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
const planName = z.string().trim().min(1).optional().catch(undefined);
const CodexPlanSchema = z.looseObject({
    plan_type: planName,
    planType: planName,
    credits: z
        .looseObject({ has_credits: flag, hasCredits: flag, unlimited: flag, overage_limit_reached: flag })
        .nullish()
        .catch(undefined),
    spend_control: z.looseObject({ reached: flag }).nullish().catch(undefined),
});

const codexReading = (groups: AllowanceGroup[], measuredAt: number, payload: unknown): AccountUsage => {
    const usage: AccountUsage = { groups, measuredAt };
    const read = CodexPlanSchema.safeParse(payload);
    if (!read.success) {
        return usage;
    }
    // The plan is independent of any credits the account can spend past its limit.
    const plan = read.data.plan_type ?? read.data.planType;
    if (plan !== undefined) {
        usage.freeTier = plan.toLowerCase() === "free";
    }
    const { credits, spend_control: spendControl } = read.data;
    const funded = credits?.has_credits === true || credits?.hasCredits === true || credits?.unlimited === true;
    const capped = credits?.overage_limit_reached === true || spendControl?.reached === true;
    if (funded && !capped) {
        usage.paidCredits = true;
    }
    return usage;
};

export const codexUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    if (body === undefined) {
        return undefined;
    }
    const meters: MeterSpec[] = [];
    appendCodexLimit(meters, body[`rate_limit`] ?? body[`rateLimit`], measuredAt, PLAN);
    appendCodexModelUsage(meters, body[`model_usage`] ?? body[`modelUsage`]);
    appendCodexLimit(meters, body[`code_review_rate_limit`] ?? body[`codeReviewRateLimit`], measuredAt, CODE_REVIEW_GROUP);
    appendCodexAdditional(meters, body[`additional_rate_limits`] ?? body[`additionalRateLimits`], measuredAt);
    const groups = allowanceGroups(meters);
    return groups.length === 0 ? undefined : codexReading(groups, measuredAt, body);
};

// Maps the app-server's `account/rateLimits/updated` snapshot (camelCase, minutes) onto the same plan windows a pulled
// reading uses.
export const codexUsageFromRateLimits = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const snapshot = asRecord(payload);
    if (snapshot === undefined) {
        return undefined;
    }
    const meters: MeterSpec[] = [];
    for (const position of ["primary", "secondary"] as const) {
        const reading = asRecord(snapshot[position]);
        const used = asNumber(reading?.[`usedPercent`] ?? reading?.[`used_percent`]);
        if (reading === undefined || used === undefined) {
            continue;
        }
        const minutes = asNumber(reading[`windowDurationMins`] ?? reading[`window_duration_mins`] ?? reading[`windowMinutes`]);
        const period = statedPeriod(minutes, 60);
        const label = codexWindowLabel(PLAN, period.periodSeconds);
        const resetsAt = resetSeconds(reading[`resetsAt`] ?? reading[`resets_at`], undefined, measuredAt);
        meters.push({
            group: PLAN,
            id: period.periodSeconds === undefined ? `${PLAN.id}:${position}` : undefined,
            label,
            utilization: clampPercent(used),
            resetsAt,
            ...period,
        });
    }
    const groups = allowanceGroups(meters);
    return groups.length === 0 ? undefined : codexReading(groups, measuredAt, snapshot);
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

const kimiWindowMeta = (seconds: number | undefined): { readonly id?: string; readonly label?: string } => {
    if (seconds === undefined) {
        return { id: `${PLAN_GROUP}:throttle`, label: "Throttle" };
    }
    if (seconds === 18_000 || seconds === 604_800) {
        return {};
    }
    const [size, unit] =
        seconds % 86_400 === 0 ? [seconds / 86_400, "day"] : seconds % 3_600 === 0 ? [seconds / 3_600, "hour"] : [Math.round(seconds / 60), "minute"];
    return { label: `${String(size)}-${unit} window` };
};

const appendKimiPool = (meters: MeterSpec[], value: unknown, seconds: number | undefined): void => {
    const pool = asRecord(value);
    const limit = asNumber(pool?.[`limit`]);
    const remaining = asNumber(pool?.[`remaining`]);
    // Kimi leaves a count of zero out: an untouched pool states only what remains, a spent one only what was used.
    const used = asNumber(pool?.[`used`]) ?? (limit === undefined || remaining === undefined ? undefined : limit - remaining);
    // A zero limit means unmetered, not spent; dividing by it would read as permanently exhausted.
    if (used === undefined || limit === undefined || limit <= 0) {
        return;
    }
    const period = statedPeriod(seconds);
    const { id, label } = kimiWindowMeta(period.periodSeconds);
    const resetsAt = resetFromIso(pool?.[`resetTime`]);
    // One undivided plan: the pool and every throttle inside it gate every model.
    meters.push({
        group: PLAN,
        id,
        label,
        utilization: clampPercent((used / limit) * 100),
        resetsAt,
        ...period,
    });
};

const KIMI_MONTH_SECONDS = 30 * 86_400;

/* The month, which only the named `usages` block carries, as the share used: the whole membership's and Kimi Code's part
   of it. Every turn spends both, so they are filed as one window, the fuller of the two. Kimi began sending them on
   2026-12-22 and refuses on them; unread until 2026-12-25, a spent month showed as the five hours' 25% left, and that
   room answered each refusal, so a held turn was re-run into the same refusal every few seconds. */
const kimiMonth = (usages: Record<string, unknown> | undefined): MeterSpec | undefined => {
    const months = [`limit_month_total`, `limit_month_code`].flatMap((key): MeterSpec[] => {
        const pool = asRecord(usages?.[key]);
        const ratio = asNumber(pool?.[`used_ratio`]);
        return ratio === undefined
            ? []
            : [{ group: PLAN, utilization: clampPercent(ratio * 100), resetsAt: resetFromIso(pool?.[`reset_time`]), ...statedPeriod(KIMI_MONTH_SECONDS) }];
    });
    return months.toSorted((left, right) => right.utilization - left.utilization)[0];
};

export const kimiUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    if (body === undefined) {
        return undefined;
    }
    const usages = asRecord(body[`usages`]);
    const month = kimiMonth(usages);
    const meters: MeterSpec[] = month === undefined ? [] : [month];
    // `usage` states no window; it is the week the subscription is sold by. An answer that names a month and no week has
    // none to file: Kimi stopped naming it by 2026-12-25 while `usage` went on reading untouched.
    if (month === undefined || usages?.[`limit_7d`] !== undefined) {
        appendKimiPool(meters, body[`usage`], 604_800);
    }
    for (const entry of Array.isArray(body[`limits`]) ? body[`limits`] : []) {
        const limit = asRecord(entry);
        appendKimiPool(meters, limit?.[`detail`], kimiWindowSeconds(limit?.[`window`]));
    }
    const groups = allowanceGroups(meters);
    return groups.length === 0 ? undefined : { groups, measuredAt };
};

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
// The same service at each host; the first is the one Google points at.
export const GOOGLE_HOSTS = [
    "https://daily-cloudcode-pa.googleapis.com/v1internal",
    "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal",
    "https://cloudcode-pa.googleapis.com/v1internal",
] as const;
// Other clients report that Google leaves the Gemini group out of the quota summary for a CLI older than 1.2.0. Here, as
// 1.0.13 on 2026-12-24, it was sent for each of 13 accounts with a Gemini week under way, and left out for 17 untouched ones
// and for the one paid account, in use, whose card then showed the one window the per-model view has as if it were the only
// limit. The answer watch says when the summary leaves out a family in use (`omits`): this may then have gone stale.
export const GOOGLE_USER_AGENT = "antigravity/cli/1.5.20 (aidev_client; os_type=darwin; arch=arm64)";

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

// Where the summary and the per-model view both name the same window by id, they are two readings of one allowance: a
// gap between them means one is being read wrong, or one of them changed what it reports.
const compareSources = (summary: readonly UsageWindow[], perModel: readonly UsageWindow[], watch: AnswerWatch | undefined): void => {
    for (const pool of perModel) {
        const named = summary.find((window) => window.id === pool.id);
        if (named !== undefined && Math.abs(named.utilization - pool.utilization) > SOURCES_AGREE_WITHIN) {
            watch?.disagree("gemini:quota-sources", pool.label ?? pool.id, [named.utilization, pool.utilization]);
        }
    }
};

// Whether the summary already covers the window a per-model reading produced: same id, any summary window gated `all`,
// or an unresolved per-model window whose group already has a named window in the summary (so a touched 59-minute Gemini
// pool doesn't duplicate `gemini:7d`).
const coveredBySummary = (pool: UsageWindow, group: AllowanceGroup, namedGroups: readonly AllowanceGroup[], namedWindows: readonly UsageWindow[]): boolean =>
    namedWindows.some((window) => window.id === pool.id || window.gates === "all") ||
    (windowPeriod(pool) === undefined && namedGroups.some((existing) => existing.id === group.id));

// The summary can report full third-party buckets while the same account's model list marks Claude disabled (Paid Pro).
// Ask both endpoints on every read. The model list confirms access and fills in quota for windows missing from the summary.
const readGoogleUsage = async (read: GoogleRead): Promise<TranslatorUsageRead> => {
    const [summary, modelList] = await Promise.all([
        googleRead(read, "retrieveUserQuotaSummary", (payload) => geminiUsageFromPayload(payload, read.measuredAt)),
        googleRead(read, "fetchAvailableModels", (payload) => GoogleModelsSchema.safeParse(payload).data),
    ]);
    const models = "value" in modelList ? modelList.value : undefined;
    const access = models === undefined ? undefined : thirdPartyGoogleAccess(models);
    const namedGroups: AllowanceGroup[] = ("value" in summary ? summary.value.groups : []).filter(
        (group) => access === true || !isThirdPartyGooglePool(group.gates),
    );
    const namedWindows = windowsOf({ groups: namedGroups });
    const setApart = namedGroups.filter((group) => group.id !== GEMINI_GROUP.id && group.id !== THIRD_PARTY_GROUP.id && group.gates !== "all");
    const perModelGroups = models === undefined ? [] : (googleModelsUsage(models, read.measuredAt, setApart.map((group) => group.gates))?.groups ?? []);
    compareSources(namedWindows, windowsOf({ groups: perModelGroups }), read.watch);
    // An untouched family is left out as a matter of course, and costs no figure.
    const geminiInUse = perModelGroups.some((group) => group.id === GEMINI_GROUP.id && group.windows.some((window) => window.utilization > 0));
    if ("value" in summary && geminiInUse && !namedGroups.some((group) => group.id === GEMINI_GROUP.id)) {
        read.watch?.omits("gemini:retrieveUserQuotaSummary", GEMINI_GROUP.id);
    }

    // One reading of both: the summary's windows first, so where both name a window the summary's figure is the one kept
    // (allowanceGroups keeps the first reading of an id), then each per-model window the summary does not cover.
    const meters: MeterSpec[] = [
        ...placedWindows({ groups: namedGroups }).map(({ group, window }) => ({ ...window, group })),
        ...placedWindows({ groups: perModelGroups })
            .filter(({ group, window }) => !coveredBySummary(window, group, namedGroups, namedWindows))
            .map(({ group, window }) => ({ ...window, group })),
    ];
    const groups = allowanceGroups(meters);
    const usage: AccountUsage = { groups, measuredAt: read.measuredAt };
    if (access !== undefined) {
        usage.unavailableModels = access ? "none" : GOOGLE_THIRD_PARTY_GATES;
    }
    if (models !== undefined) {
        // An empty or unreadable list tells us nothing about earlier restrictions.
        if (Object.values(models.models).some((entry) => entry !== undefined)) {
            usage.disabledModels = disabledGoogleModels(models);
        }
        usage.retiredModels = retiredGoogleModels(models);
    }
    if (windowsOf(usage).length > 0 || usage.unavailableModels !== undefined || (usage.disabledModels?.length ?? 0) > 0) {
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

        if (params.provider === "grok") {
            return await readGrokUsage(
                ({ url, endpoint, watched }) =>
                    apiCall({ ...params, authIndex, url, endpoint, method: "GET", header: grokHeaders("$TOKEN$"), signal, watch: watched ? params.watch : undefined }),
                measuredAt,
            );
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
