import { retryAfterMs, sleep } from "@intentic/base/async";
import type { TrialHealth } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { Config } from "../config.js";

// Pool of intentic's own model keys, since a single free-tier key exhausts in minutes. A refusal quarantines just the
// (key, model) pair it was observed on, not the whole key, since quota is metered per model upstream too; rotation
// spreads traffic across the healthy pool.

// True for a status worth trying the next key on (401/403/429/5xx); anything else is about this request and fails
// identically everywhere. Read again after the walk to tell whether nobody served the message, so it isn't billed.
export const poolRefused = (status: number): boolean => status === 401 || status === 403 || status === 429 || status >= 500;

// Strips a trailing `# comment`: a dotenv loader keeps everything after `=`, but a compose/Komodo/`export` value never
// passes a dotenv parser, so the comment must be stripped here. A comment-only value reads as empty.
const withoutInlineComment = (raw: string): string => {
    const text = raw.trimStart();
    if (text.startsWith(`#`)) {
        return ``;
    }
    const comment = text.search(/\s#/);
    return comment === -1 ? text : text.slice(0, comment);
};

// Comma-separated list with no spaces in an entry; exported since TRIAL_MODELS must parse identically.
export const listed = (raw: string): string[] =>
    withoutInlineComment(raw)
        .split(`,`)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ``);

const trialKeys = (config: Config): string[] => listed(config.trial.keys);

// Empty keys is the correct off-state for self-hosting: nothing to spend, so the trial just 404s.
export const trialEnabled = (config: Config): boolean => trialKeys(config).length > 0;

export type Fetcher = typeof fetch;

// The compatibility shim wants `Authorization: Bearer`; Google's own surface rejects a bearer outright (401) and wants
// `x-goog-api-key` instead. Sending both doesn't help — the bearer wins.
export type UpstreamAuth = "bearer" | "goog";

const authHeaders = (auth: UpstreamAuth, key: string): Record<string, string> =>
    auth === `goog` ? { "x-goog-api-key": key } : { authorization: `Bearer ${key}` };

export interface UpstreamAttempt {
    readonly response: Response;
    // How many (key, model) pairs were tried; logged only, never returned to the caller.
    readonly tried: number;
    // Which model answered; the one walk detail the caller gets. Undefined for a request with no model dimension.
    readonly model?: string;
}

export interface TrialServiceStatus {
    readonly health: TrialHealth;
    readonly retryAt?: string;
}

export interface TrialCall {
    readonly method: string;
    readonly url?: string;
    readonly auth?: UpstreamAuth;
    readonly observeHealth?: boolean;
    // Chat can wait for one rate-limited pair to reopen within the original request deadline.
    readonly retryQuota?: AbortSignal;
    // Candidate models in preference order, each its own quota bucket upstream; omitted with no model dimension.
    readonly models?: readonly string[];
    // Request body for a given candidate, called once per attempt; absent on a GET.
    readonly body?: (model: string | undefined) => string;
}

export interface TrialPool {
    readonly call: (path: string, init: TrialCall) => Promise<UpstreamAttempt | undefined>;
    readonly status: () => TrialServiceStatus;
}

// Attempt timeout covers response headers only: past any healthy answer, but short enough to abandon a hung one while
// the user waits. The pool deadline spans the whole walk, so a dead first rung can't consume the fallback's chance to
// answer.
const ATTEMPT_TIMEOUT_MS = 20_000;
const POOL_DEADLINE_MS = 60_000;
const AUTH_QUARANTINE_MS = 5 * 60_000;
const QUOTA_QUARANTINE_MS = 30_000;
const FAILURE_QUARANTINE_MS = 10_000;
// A timeout, unlike a refusal, is evidence about the model itself, not the key: it hangs identically everywhere, so the
// first one cools the whole model instead of being rediscovered per credential. A demotion, not a verdict; one answer
// restores it. Each hang in a row doubles the wait, up to a day: a trial gets a few new people a day, so a flat five
// minutes made nearly every one of them pay the 20 s timeout to rediscover a rung that had hung for weeks
// (gemini-flash-latest, 2026-12).
const MODEL_COOLDOWN_MS = 5 * 60_000;
const MODEL_COOLDOWN_MAX_MS = 24 * 60 * 60_000;

// Rungs that answered nothing, by model: `until` when each may be asked again, and how many hangs in a row it has had,
// kept past the cooldown's end so the next hang waits longer. Separate from key quarantine, since only this is inferred
// from silence.
const modelCooling = () => {
    const until = new Map<string, number>();
    const hangs = new Map<string, number>();
    return {
        until,
        hung: (model: string | undefined, at: number): void => {
            if (model !== undefined) {
                const inARow = (hangs.get(model) ?? 0) + 1;
                hangs.set(model, inARow);
                until.set(model, at + Math.min(MODEL_COOLDOWN_MS * 2 ** (inARow - 1), MODEL_COOLDOWN_MAX_MS));
            }
        },
        answered: (model: string | undefined): void => {
            if (model !== undefined) {
                until.delete(model);
                hangs.delete(model);
            }
        },
    };
};

const quarantineMs = (response: Response, now: number): number | undefined => {
    if (response.status === 401 || response.status === 403) {
        return AUTH_QUARANTINE_MS;
    }
    if (response.status === 429) {
        return retryAfterMs(response.headers, { now }) ?? QUOTA_QUARANTINE_MS;
    }
    return response.status >= 500 ? FAILURE_QUARANTINE_MS : undefined;
};

// Quarantine keys on (key, model): Google meters each model separately, so a 429 on one model says nothing about
// another, and sidelining the whole key would waste a credential the fallback rung could still use.
const bucket = (key: string, model: string | undefined): string => `${key}\u0000${model ?? ``}`;

// Deadline for response headers. A response that starts streaming keeps its connection.
const responseWithin = async (fetchFn: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<Response | undefined> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            controller.abort();
            resolve(undefined);
        }, timeoutMs);
    });
    const requested = Promise.resolve()
        .then(() => fetchFn(url, { ...init, signal: controller.signal }))
        .catch(() => undefined);
    try {
        return await Promise.race([requested, expired]);
    } finally {
        clearTimeout(timer);
    }
};

interface QuotaRetry {
    readonly key: string;
    readonly model: string | undefined;
    readonly retryAt: number;
}

// A 429 declined the call before any answer streamed. Give the first quota window that reopens one chance inside the
// same call, so the turn can keep going without restarting or spending another trial step.
const waitForQuota = async (
    retries: QuotaRetry[],
    deadline: number,
    signal: AbortSignal,
    now: () => number,
    servable: (model: string | undefined, at: number) => boolean,
): Promise<QuotaRetry | undefined> => {
    const at = now();
    const latestStart = deadline - ATTEMPT_TIMEOUT_MS;
    const retry = retries.sort((a, b) => a.retryAt - b.retryAt).find(({ model, retryAt }) => servable(model, Math.max(retryAt, at)));
    if (retry === undefined || Math.max(retry.retryAt, at) > latestStart || signal.aborted) {
        return undefined;
    }
    await sleep(Math.max(0, retry.retryAt - at), { signal });
    return signal.aborted || now() > latestStart ? undefined : retry;
};

// Rotation, quarantine and health live on the route instance, so each app gets an independent view of its own keys. The
// timeout covers response headers only; once fetch resolves, a healthy streamed body is left to run.
export const createTrialPool = (config: Config, fetchFn: Fetcher, now: () => number = Date.now): TrialPool => {
    const keys = trialKeys(config);
    const quarantine = new Map<string, number>();
    const retryingQuota = new Set<string>();
    const cooling = modelCooling();
    let cursor = 0;
    let service: { health: TrialHealth; retryAt?: number } = { health: `unknown` };

    // One rotation per call, reused across every rung, or the cursor would advance once per rung and favor whichever
    // key the last model landed on.
    const rotatedKeys = (): readonly string[] => {
        if (keys.length === 0) {
            return [];
        }
        const start = cursor % keys.length;
        cursor = (cursor + 1) % keys.length;
        return [...keys.slice(start), ...keys.slice(0, start)];
    };

    const keyReady = (pair: string, at: number): boolean => (quarantine.get(pair) ?? 0) <= at && !retryingQuota.has(pair);

    // A rung still cooling is skipped entirely: no key on it is worth the wait.
    const servable = (model: string | undefined, at: number): boolean => model === undefined || (cooling.until.get(model) ?? 0) <= at;

    // Expired quarantine/cooldown entries are deleted here, where every reader (health, retry, status) passes: leaving
    // them would turn one past refusal into a "degraded" reading nothing but a restart clears.
    const liveRetries = (at: number): readonly number[] => {
        const times: number[] = [];
        for (const sidelines of [quarantine, cooling.until]) {
            for (const [entry, retry] of sidelines) {
                if (retry <= at) {
                    sidelines.delete(entry);
                    continue;
                }
                times.push(retry);
            }
        }
        return times;
    };

    const nextRetry = (at: number): number | undefined => {
        const times = liveRetries(at);
        return times.length === 0 ? undefined : Math.min(...times);
    };
    // Walks every candidate model (outer loop, so the ladder's preference order holds — no interleaving) and within
    // each, its healthy keys, under one deadline for the whole walk so a dead first rung can't starve the fallback.
    const call: TrialPool["call"] = async (path, init) => {
        const started = now();
        const deadline = started + POOL_DEADLINE_MS;
        const url = init.url ?? `${config.trial.baseUrl}${path}`;
        const rotation = rotatedKeys();
        const candidates: readonly (string | undefined)[] = init.models === undefined || init.models.length === 0 ? [undefined] : init.models;
        let last: Response | undefined;
        let lastModel: string | undefined;
        let tried = 0;
        const quotaRetries: QuotaRetry[] = [];

        const attempt = async (key: string, model: string | undefined, remaining: number): Promise<`answered` | `refused` | `silent`> => {
            tried += 1;
            const pair = bucket(key, model);
            const request: RequestInit = {
                method: init.method,
                headers: { ...authHeaders(init.auth ?? `bearer`, key), "content-type": `application/json` },
                body: init.body?.(model),
            };
            const response = await responseWithin(fetchFn, url, request, Math.min(ATTEMPT_TIMEOUT_MS, remaining));
            const at = now();
            if (response === undefined) {
                quarantine.set(pair, at + FAILURE_QUARANTINE_MS);
                cooling.hung(model, at);
                return `silent`;
            }
            await last?.body?.cancel().catch(() => undefined);
            last = response;
            lastModel = model;
            if (!poolRefused(response.status)) {
                quarantine.delete(pair);
                cooling.answered(model);
                return `answered`;
            }
            const retryAt = at + (quarantineMs(response, at) ?? FAILURE_QUARANTINE_MS);
            quarantine.set(pair, retryAt);
            if (response.status === 429) {
                quotaRetries.push({ key, model, retryAt });
            }
            return `refused`;
        };

        const retryAfterQuota = async (signal: AbortSignal): Promise<boolean> => {
            const retry = await waitForQuota(quotaRetries, deadline, signal, now, servable);
            if (retry === undefined || signal.aborted) {
                return false;
            }
            const at = now();
            const pair = bucket(retry.key, retry.model);
            if (!keyReady(pair, at) || !servable(retry.model, at)) {
                return false;
            }
            retryingQuota.add(pair);
            try {
                return (await attempt(retry.key, retry.model, deadline - at)) === `answered`;
            } finally {
                retryingQuota.delete(pair);
            }
        };

        // If every rung is cooling, ignore the cooldowns for this walk.
        const warm = candidates.filter((model) => servable(model, started));
        let obstructed = warm.length !== candidates.length;
        let answered = false;
        walk: for (const model of warm.length > 0 ? warm : candidates) {
            for (const key of rotation) {
                const at = now();
                if (!keyReady(bucket(key, model), at)) {
                    obstructed = true;
                    continue;
                }
                const remaining = deadline - at;
                if (remaining <= 0) {
                    break walk;
                }
                const result = await attempt(key, model, remaining);
                if (result === `answered`) {
                    answered = true;
                    break walk;
                }
                if (result === `silent` && model !== undefined) {
                    break;
                }
            }
        }
        if (!answered && init.retryQuota !== undefined) {
            answered = await retryAfterQuota(init.retryQuota);
        }
        if (init.observeHealth === true && answered) {
            service = { health: tried === 1 && !obstructed ? `healthy` : `degraded` };
        } else if (init.observeHealth === true) {
            const at = now();
            service = { health: `unavailable`, retryAt: nextRetry(at) ?? at + FAILURE_QUARANTINE_MS };
        }
        return last === undefined ? undefined : { response: last, tried, ...(lastModel === undefined ? {} : { model: lastModel }) };
    };

    return {
        call,
        status: () => {
            const at = now();
            const sidelined = liveRetries(at).length;
            if (service.health === `unavailable` && service.retryAt !== undefined && service.retryAt <= at) {
                service = { health: `unknown` };
            }
            // Degraded expires with its cause: once nothing is sitting out a window, the last thing the pool did was
            // answer, so it reads as healthy again rather than outliving the refusal for hours.
            if (service.health === `degraded` && sidelined === 0) {
                service = { health: `healthy` };
            }
            return {
                health: service.health,
                ...(service.retryAt === undefined ? {} : { retryAt: new Date(service.retryAt).toISOString() }),
            };
        },
    };
};
