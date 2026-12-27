import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { BEARER_ENDPOINT_SOURCE, type RunnerCredential } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { HarnessCredentialsResult } from "../agent/providers/harness-credentials.js";
import { REQUEST_REFRAMED, RESPONSE_REFRAMED, forwardHeaders } from "../http/forward-headers.js";
import { isTranslatorGatewayUrl } from "../http/translator-gateway-url.js";
import { opt } from "../opt.js";

// LENDING THIS SANDBOX'S MODEL ACCESS TO ITS OWN RUNNERS (runners/runner-credentials.routes.ts), which spend this
// sandbox's providers for the turns it handed them. What travels is the least a turn needs: an access token minted for
// it, a route to dial, or a key that does not rotate. A refresh token never leaves, and neither does the translator's
// own bearer: a runner reaches the translator only through a door that sets that bearer itself. Another of the owner's
// sandboxes is never lent anything (links.md, 2026-11-11): it signs in itself, or takes a static key from the hub.

// Exported for its unit test: every arm is a rule about what leaves the sandbox. `envOauth` travels as an ordinary
// oauth value since resolution answers {} for it; an API-key-shaped fallback stays home instead.
export const toRunnerCredential = (resolved: HarnessCredentialsResult, translatorUrl: string, envOauth: string, provider?: string): RunnerCredential => {
    if (!resolved.ok) {
        return { ok: false, ...opt("code", resolved.code), message: resolved.message };
    }
    const { oauthToken, endpoint, account } = resolved.credentials;
    if (endpoint !== undefined) {
        // The translator's gateway on this daemon's loopback carries the translator's bearer as surely as the translator
        // does, and reaches nothing from a runner's machine: either is the route, never the credential.
        if (translatorUrl !== "" && (endpoint.baseUrl === translatorUrl || isTranslatorGatewayUrl(endpoint.baseUrl))) {
            // Whose subscription, where one is spent: its requests are then placed on one account each, as they are here.
            const placed = isTranslatorGatewayUrl(endpoint.baseUrl) ? provider : undefined;
            return { ok: true, kind: "parent-translator", model: endpoint.model, ...opt("provider", placed), ...opt("contextWindow", endpoint.contextWindow) };
        }
        const configured = provider === undefined ? undefined : endpointIdOf(provider);
        return {
            ok: true,
            kind: "endpoint",
            baseUrl: endpoint.baseUrl,
            authToken: endpoint.authToken,
            model: endpoint.model,
            ...opt("source", configured === undefined ? undefined : `${BEARER_ENDPOINT_SOURCE}:${configured}`),
            ...opt("contextWindow", endpoint.contextWindow),
        };
    }
    if (oauthToken !== undefined) {
        return { ok: true, kind: "oauth", accessToken: oauthToken, ...opt("account", account) };
    }
    if (envOauth !== "") {
        return { ok: true, kind: "oauth", accessToken: envOauth };
    }
    return {
        ok: false,
        message: "The origin sandbox has no credential this turn can travel with — connect a Claude account there.",
    };
};

// The borrower's credential must never reach the one lent to, in any place a model API reads one from, so it goes with the
// hop-by-hop and reframed headers and the lender's own is set in its place. The link header goes too, for the same reason.
const DROPPED_HEADERS = [...REQUEST_REFRAMED, "authorization", "x-api-key", "x-goog-api-key", "x-intentic-link"];

/**
 * One model request sent on to `url` under `credential` in place of the one it came with. Streamed both ways, so a long
 * SSE turn is never buffered in memory, and given up when its sender is.
 */
export const forwardModelRequest = async (
    request: Request,
    url: string,
    credential: Readonly<Record<string, string>>,
    fetchImpl: typeof fetch = fetch,
): Promise<Response> => {
    const headers = forwardHeaders(request.headers, DROPPED_HEADERS);
    for (const [name, value] of Object.entries(credential)) {
        headers.set(name, value);
    }
    // `duplex` lets fetch send an unmeasured body.
    const init: RequestInit & { duplex?: "half" } = { method: request.method, headers, signal: request.signal };
    if (request.body !== null) {
        init.body = request.body;
        init.duplex = "half";
    }
    const upstream = await fetchImpl(url, init);
    // fetch has decoded the body and the upstream's hop-by-hop headers describe its connection to this daemon, so neither
    // its encoding nor its framing goes on to the borrower.
    return new Response(upstream.body, { status: upstream.status, headers: forwardHeaders(upstream.headers, RESPONSE_REFRAMED) });
};

/** One request relayed to this sandbox's loopback translator, `rest` being the path under the door it arrived at. */
export const forwardToTranslator = async (request: Request, rest: string, translator: { readonly url: string; readonly token: string }): Promise<Response> =>
    translator.url === ""
        ? Response.json({ error: "this sandbox has no model translator" }, { status: 503 })
        : await forwardModelRequest(request, `${translator.url.replace(/\/$/, "")}${rest}${new URL(request.url).search}`, { authorization: `Bearer ${translator.token}` });
