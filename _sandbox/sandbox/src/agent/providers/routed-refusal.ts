import type { HarnessCredential } from "./agent-request.js";
import { parseJsonOr } from "@intentic/base/json";

// Distinguishes an auth refusal (a subscription that excludes the model, which the proxy then answers instantly and
// forever) from a real outage; the harness sees both as a bare 5xx and retries either way. Reads the response body as
// text, since the SDK's own classification discards it, and probes the endpoint for the vendor's actual sentence.

// The plan doesn't include this model, in the vendors' own wording: ChatGPT's `model_not_found` ("The 'gpt-6.1-terra'
// model is not supported when using Codex with a ChatGPT account."), Kimi's "Your current subscription does not have
// access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.". Read in lower case. The translator
// gateway reads the same words as one account's plan, and asks the next (translator-gateway.ts outcomeOf).
// allow(dependency-text): ChatGPT's and Kimi's own refusals as the translator relays them; an unseen wording is handed on.
const PLAN_LACKS_MODEL = ["model_not_found", "does not have access", "upgrade to higher-tier"] as const;

// Markers for refusals that won't clear on retry; each names the credential or model, not the moment.
const TERMINAL_REFUSALS = [
    // The proxy disabled the only credential that could serve this model; the upstream's words follow.
    "auth_unavailable",
    "no auth available",
    // The upstream's own refusal, seen on the first call before the proxy files the credential away.
    "authentication_error",
    "authentication_failed",
    ...PLAN_LACKS_MODEL,
    "not have access to",
    // The route exists but the model behind it doesn't; no retry fixes that.
    "unknown provider for model",
] as const;

/**
 * Whether a refusal says the plan of the credential that gave it lacks the model, in any vendor's words for it, and not
 * a transport or capacity failure the proxy wrapped in the same envelope (transientUpstream).
 */
export const planLacksModel = (body: string): boolean => {
    const haystack = body.toLowerCase();
    return PLAN_LACKS_MODEL.some((marker) => haystack.includes(marker)) && !transientUpstream(body);
};

// The sentence to show the user, or undefined if a retry might still outlast this. Reads the body as text, not a fixed
// shape, since the wrapping around the vendor's sentence changes across releases.
export const routedRefusal = (body: string): string | undefined => {
    const haystack = body.toLowerCase();
    if (!TERMINAL_REFUSALS.some((marker) => haystack.includes(marker))) {
        return undefined;
    }
    // The envelope names the credential whatever went wrong, so the cause decides: a stalled dial is this minute's
    // problem, not this plan's.
    if (transientUpstream(body)) {
        return undefined;
    }
    return upstreamSentence(body) ?? body.trim().slice(0, REFUSAL_CHARS);
};

// Causes that clear on their own, in the words the proxy's Go transport and the vendors' gateways use. The proxy files
// the credential away for any of them and then reports "no auth available", which is why the envelope can't be read
// alone. `Service Unavailable` is deliberately absent: it wraps every one of these 503s, terminal ones included.
// A vendor's generic 5xx sentence ("The server had an error while processing your request", a bare overloaded or bad
// gateway) is the outage it names, never a plan's refusal: read as terminal through the "no auth available" envelope,
// one hid kimi-k3.1-pro from the picker for a day behind a Moonshot 500 (2026-12-18). Only the bare sentences are here:
// a 500 with a cause of its own (a template's refusal) keeps its reading.
const TRANSIENT_CAUSES =
    /i\/o timeout|context deadline exceeded|connection (?:refused|reset)|no such host|temporary failure in name resolution|dial (?:tcp|upstream)|\bEOF\b|tls handshake|no capacity available|server had an error|internal server error|bad gateway|gateway timeout|\boverloaded\b/i;

// True when the failure behind a refusal envelope is transport or capacity, so the credential is worth another call.
// Reads the cause the proxy names, not the envelope around it.
export const transientUpstream = (body: string): boolean => TRANSIENT_CAUSES.test(upstreamCause(body) ?? body);

// Long enough for the vendor's sentence, short enough that a JSON wall never becomes the shown error.
const REFUSAL_CHARS = 400;

// The cause the proxy names after 'last upstream error', minus its own error code and closing paren. Undefined when
// the text names no upstream cause, which is the envelope standing alone.
const upstreamCause = (text: string): string | undefined => /last upstream error:\s*(?:[a-z_]+:\s*)?(.+?)\)?\s*$/is.exec(text)?.[1];

// Extracts the vendor's own sentence from the proxy's error envelope: the tail after 'last upstream error' when
// present, else the whole message. Undefined when there's no JSON to read.
const upstreamSentence = (body: string): string | undefined => {
    const parsed = parseJsonOr(body, undefined) as { error?: { message?: unknown }; message?: unknown } | null | undefined;
    const message = parsed?.error?.message ?? parsed?.message;
    if (typeof message !== "string") {
        return undefined;
    }
    return (upstreamCause(message) ?? message).trim().slice(0, REFUSAL_CHARS);
};

export interface RoutedEndpoint {
    readonly baseUrl: string;
    readonly authToken: string;
    readonly model: string;
}

// A turn's routed endpoint, or undefined for a native Claude turn, which has nothing to ask. The trial rides the
// translator the same way, so it is asked too.
export const routedEndpointOf = (credential: HarnessCredential, model: string | undefined): RoutedEndpoint | undefined =>
    (credential.kind === "routed" || credential.kind === "trial") && model !== undefined
        ? { baseUrl: credential.baseUrl, authToken: credential.authToken, model }
        : undefined;

// Smallest legal Messages request: one token out, one word in, no tools. Never throws; any failure to read an answer
// just means carry on as before, since ending the turn sooner is this function's only power.
export const probeRoutedEndpoint = async (
    endpoint: RoutedEndpoint,
    options: { readonly fetchFn?: typeof fetch; readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<string | undefined> => {
    const fetchFn = options.fetchFn ?? fetch;
    // Short: the instant refusal this hunts for arrives in milliseconds; anything slower isn't it.
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
    try {
        const response = await fetchFn(`${endpoint.baseUrl.replace(/\/$/, "")}/v1/messages`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "anthropic-version": "2023-06-01",
                authorization: `Bearer ${endpoint.authToken}`,
                "x-api-key": endpoint.authToken,
            },
            body: JSON.stringify({ model: endpoint.model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
            signal,
        });
        if (response.ok) {
            return undefined;
        }
        return routedRefusal(await response.text());
    } catch {
        return undefined;
    }
};
