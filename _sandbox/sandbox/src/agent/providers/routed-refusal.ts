import { opt } from "../../opt.js";
import type { HarnessCredential } from "./agent-request.js";
import { parseJsonOr } from "@intentic/base/json";
import { apiModel } from "@intentic/sandbox-contract/models/model-order";
import { isDeadKeyText } from "../../engines/failure-sentences.js";

// Distinguishes an auth refusal (a subscription that excludes the model, which the proxy then answers instantly and
// forever) from a real outage; the harness sees both as a bare 5xx and retries either way. Reads the response body as
// text, since the SDK's own classification discards it, and probes the endpoint for the vendor's actual sentence.

// The plan doesn't include this model, in the vendors' own wording: ChatGPT's `model_not_found` ("The 'gpt-6.1-terra'
// model is not supported when using Codex with a ChatGPT account."), Kimi's "Your current subscription does not have
// access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.", Z.ai's code 1311 ("Your current
// subscription plan does not yet include access to GLM-5.4"), Muse Code's "model `…` does not exist or you lack access",
// Cursor's "Claude Opus 5.6 is not included in your weekly usage Buy credits or switch to a Grok model to continue.",
// which went out uncoded, so the model stayed on offer and five turns were sent to it in eight minutes (2026-12-22).
// Read in lower case. The translator gateway reads the same words as one account's plan, and asks the next
// (translator-gateway.ts outcomeOf).
// each vendor's own refusal, ChatGPT's and Kimi's as the translator relays them; an unseen wording is handed on.
const PLAN_LACKS_MODEL = [
    "model_not_found",
    "does not have access",
    "upgrade to higher-tier",
    "does not yet include access to",
    // The same code on BigModel, Z.ai's mainland estate: "当前订阅套餐暂未开放GLM-5.4权限".
    "当前订阅套餐暂未开放",
    "does not exist or you lack access",
    "is not included in your weekly usage",
] as const;

// Markers for refusals that won't clear on retry; each names the credential or model, not the moment.
const TERMINAL_REFUSALS = [
    // The proxy disabled the only credential that could serve this model; the upstream's words follow, and where none do
    // it is no refusal (awaitsRenewal).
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
    if (!TERMINAL_REFUSALS.some((marker) => haystack.includes(marker)) && !isDeadKeyText(body)) {
        return undefined;
    }
    // The envelope names the credential whatever went wrong, so the cause decides: a stalled dial is this minute's
    // problem, not this plan's.
    if (transientUpstream(body)) {
        return undefined;
    }
    return sentenceIn(body);
};

// The vendor's sentence, with the dead key still named where only the body's code named it: Meta words one as a bare
// "Unauthorized" under `invalid_api_key`, which alone read as the plan lacking the model.
const sentenceIn = (body: string): string => {
    const said = upstreamSentence(body) ?? body.trim().slice(0, REFUSAL_CHARS);
    return isDeadKeyText(body) && !isDeadKeyText(said) ? `${said.replace(/[.!]+$/u, "")}: invalid API key` : said;
};

// Causes that clear on their own, in the words the proxy's Go transport and the vendors' gateways use. The proxy files
// the credential away for any of them and then reports "no auth available", which is why the envelope can't be read
// alone. `Service Unavailable` is deliberately absent: it wraps every one of these 503s, terminal ones included.
// A vendor's generic 5xx sentence ("The server had an error while processing your request", a bare overloaded or bad
// gateway) is the outage it names, never a plan's refusal: read as terminal through the "no auth available" envelope,
// one hid kimi-k3.1-pro from the picker for a day behind a Moonshot 500 (2026-12-18). Only the bare sentences are here:
// a 500 with a cause of its own (a template's refusal) keeps its reading. A renewal the vendor's sign-in server never
// answered, or answered with a 5xx, is that server's outage: the proxy tries it again, and a dead sign-in is "rejected".
const TRANSIENT_CAUSES =
    /i\/o timeout|context deadline exceeded|connection (?:refused|reset)|no such host|temporary failure in name resolution|dial (?:tcp|upstream)|\bEOF\b|tls handshake|no capacity available|refresh request failed|refresh failed with status 5\d\d|server had an error|internal server error|bad gateway|gateway timeout|\boverloaded\b/i;

/**
 * Whether the proxy turned a request away with no refusal behind it: `auth_unavailable` naming no upstream cause. It says
 * that of a credential whose access token ran out before its renewal landed, and nothing reached the vendor. A sign-in
 * that is dead and a plan that lacks the model each carry their cause. Kimi's tokens live fifteen minutes, are renewed
 * five before the end, and a renewal that fails is tried again only as the token expires (CLIProxyAPI 8.1.39): every
 * request in that second or two is answered so. Read as terminal, one ended a 45-minute turn as "off the plan" with 66%
 * of the allowance left, a tenth of a second before the renewal landed (2026-12-28).
 */
export const awaitsRenewal = (body: string): boolean => /auth_unavailable: no auth available/i.test(body) && !/last upstream error:/i.test(body);

// True when the failure behind a refusal envelope is transport, capacity or a renewal under way, so the credential is
// worth another call. Reads the cause the proxy names, not the envelope around it.
export const transientUpstream = (body: string): boolean => awaitsRenewal(body) || TRANSIENT_CAUSES.test(upstreamCause(body) ?? body);

// Long enough for the vendor's sentence, short enough that a JSON wall never becomes the shown error.
const REFUSAL_CHARS = 400;

// The cause the proxy names after 'last upstream error', minus its own error code and closing paren. Undefined when
// the text names no upstream cause, which is the envelope standing alone.
const upstreamCause = (text: string): string | undefined => /last upstream error:\s*(?:[a-z_]+:\s*)?(.+?)\)?\s*$/is.exec(text)?.[1];

// Extracts the vendor's own sentence from the proxy's error envelope: the tail after 'last upstream error' when
// present, else the whole message. Undefined when there's no JSON to read.
const upstreamSentence = (body: string): string | undefined => {
    const parsed = parseJsonOr(body, undefined) as { error?: { message?: unknown }; message?: unknown; msg?: unknown } | null | undefined;
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.msg;
    if (typeof message !== "string") {
        return undefined;
    }
    return (upstreamCause(message) ?? message).trim().slice(0, REFUSAL_CHARS);
};

export interface RoutedEndpoint {
    readonly baseUrl: string;
    // Empty where the endpoint has no key.
    readonly authToken: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly model: string;
}

// The smallest legal request on each wire a loop may have been refused on, and where under the base it goes.
const PROBES = {
    "anthropic-messages": { path: "/v1/messages", body: { max_tokens: 1, messages: [{ role: "user", content: "ping" }] } },
    "openai-responses": { path: "/responses", body: { max_output_tokens: 16, input: "ping", store: false } },
} as const;
type ProbedWire = keyof typeof PROBES;

// A turn's routed endpoint, or undefined for a native Claude turn, which has nothing to ask.
export const routedEndpointOf = (credential: HarnessCredential, model: string | undefined): RoutedEndpoint | undefined =>
    credential.kind === "routed" && model !== undefined
        ? { baseUrl: credential.baseUrl, authToken: credential.authToken, ...opt("headers", credential.headers), model }
        : undefined;

// The model as the turn's records name it. A routed turn's catalog has no `[1m]` id: that suffix is said to the CLI alone
// (agent/providers/routes/glm-models.ts).
export const servedName = (model: string, routed: RoutedEndpoint | undefined): string => (routed === undefined ? model : apiModel(model));


export interface ProbeOptions {
    readonly fetchFn?: typeof fetch;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly wire?: ProbedWire;
}

// Whether a body served as a success says in itself that it is not one.
const refusedInside = (body: string): boolean => (parseJsonOr(body, undefined) as { success?: unknown } | null | undefined)?.success === false;

// Smallest legal request: a token or a few out, one word in, no tools. The body of a refusal, or undefined where the
// endpoint served it or gave no answer. A refusal can come as a 200: Z.ai's Responses endpoint answers a dead key with
// `{"code":1000,"msg":"身份验证失败。","success":false}` (read live 2026-12-22). Never throws; any failure to read one just means carry on as before, since
// ending the turn sooner is all an answer is used for.
const refusedBody = async (endpoint: RoutedEndpoint, options: ProbeOptions): Promise<string | undefined> => {
    const fetchFn = options.fetchFn ?? fetch;
    // Short: the instant refusal this hunts for arrives in milliseconds; anything slower isn't it.
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
    try {
        const probe = PROBES[options.wire ?? "anthropic-messages"];
        const response = await fetchFn(`${endpoint.baseUrl.replace(/\/$/, "")}${probe.path}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "anthropic-version": "2023-06-01",
                ...(endpoint.authToken.trim() === "" ? {} : { authorization: `Bearer ${endpoint.authToken}`, "x-api-key": endpoint.authToken }),
                // Last, as an endpoint's own headers go everywhere: they are how some gateways are signed in to.
                ...endpoint.headers,
            },
            body: JSON.stringify({ model: endpoint.model, ...probe.body }),
            signal,
        });
        const body = await response.text();
        return response.ok && !refusedInside(body) ? undefined : body;
    } catch {
        // an endpoint that gives no answer says nothing about the refusal, and the loop's own retry goes on.
        return undefined;
    }
};

/** The vendor's sentence where the endpoint refuses this model for good, or undefined if a retry might still outlast it. */
export const probeRoutedEndpoint = async (endpoint: RoutedEndpoint, options: ProbeOptions = {}): Promise<string | undefined> => {
    const body = await refusedBody(endpoint, options);
    return body === undefined ? undefined : routedRefusal(body);
};

/**
 * What the endpoint says when it turns a request away, whatever it says: for a loop that kept the vendor's words to
 * itself. Claude Code retries every 429 without quoting it; Codex ends on "exceeded retry limit, last status: 429 Too
 * Many Requests", or on "stream disconnected before completion" where the refusal came as a 200. So Z.ai's
 * "Weekly/Monthly Limit Exhausted" read as a throttle on the one and a dropped connection on the other.
 */
export const askRefusal = async (endpoint: RoutedEndpoint, options: ProbeOptions = {}): Promise<string | undefined> => {
    const body = await refusedBody(endpoint, options);
    const said = body === undefined ? "" : sentenceIn(body);
    return said === "" ? undefined : said;
};
