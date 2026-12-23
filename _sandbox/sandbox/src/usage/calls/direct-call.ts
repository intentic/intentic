import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { retryAfterMs } from "@intentic/base/async";
import { readFailure } from "../payload.js";

// One call to a provider's own usage endpoint with a credential this daemon holds, answered as a reader can use it: the
// JSON it said, or why there is none. The counterpart of usage/translator-api-call.ts, which asks with a credential it
// never sees.

/** What a usage endpoint said, or why a reader has nothing; a 429 also carries how long to stay away. */
export type DirectAnswer = { readonly payload: JsonValue } | { readonly failure: string; readonly retryAfterMs?: number };

const NOT_JSON = Symbol("not JSON");
const TIMEOUT_MS = 10_000;

// Stay-away for a 429 whose retry-after says nothing usable (absent, malformed, or `0`, which Anthropic's does send).
// Without it a rate-limited account is retried by every trigger, which is what keeps the endpoint's budget spent.
export const RATE_LIMIT_PARK_MS = 10 * 60_000;

/** How long a 429 asks to be left alone for. Every reader of one endpoint must agree on it, or they spend one budget twice. */
export const rateLimitParkMs = (response: Response): number => {
    // Seconds or a date; nothing usable, or a stay-away already over, falls back to the park rather than to an
    // immediate retry.
    const asked = retryAfterMs(response.headers);
    return asked !== undefined && asked > 0 ? asked : RATE_LIMIT_PARK_MS;
};

/** Never rejects: a call that did not get through is a failure in words, like every other. */
export const directCall = async (url: string, init: RequestInit, fetchFn: typeof fetch, signal: AbortSignal = AbortSignal.timeout(TIMEOUT_MS)): Promise<DirectAnswer> => {
    try {
        const response = await fetchFn(url, { ...init, signal });
        const body = await response.text();
        if (response.status === 429) {
            return { failure: "the provider is rate-limiting reads", retryAfterMs: rateLimitParkMs(response) };
        }
        if (!response.ok) {
            return { failure: readFailure(response.status, body) };
        }
        const payload = parseJsonOr(body, NOT_JSON);
        return payload === NOT_JSON ? { failure: "the provider answered something that is not JSON" } : { payload };
    } catch {
        // allow(silent-catch): a read that never reached the provider keeps the last reading, and says so on it
        return { failure: signal.aborted ? "the provider did not answer in time" : "the provider could not be reached" };
    }
};
