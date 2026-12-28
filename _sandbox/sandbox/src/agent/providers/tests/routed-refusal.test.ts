import { askRefusal, probeRoutedEndpoint, routedRefusal, routedEndpointOf, transientUpstream } from "../routed-refusal.js";

// Pins the distinction the module exists for: a 5xx to ride out vs. one to never wait for, both arriving from the SDK
// as `server_error` with no body. Strings below are verbatim from this sandbox's translator.

const AUTH_UNAVAILABLE = JSON.stringify({
    type: "error",
    error: {
        type: "api_error",
        message:
            "auth_unavailable: no auth available (providers=kimi, model=kimi-k2.7-code-highspeed; last upstream error: " +
            "authentication_error: Your current subscription does not have access to kimi-for-coding-highspeed. " +
            "Upgrade to higher-tier Kimi Code plans.)",
    },
});

// Before the proxy files the credential away: the upstream's own 401, wrapped once.
const UPSTREAM_401 = JSON.stringify({
    type: "error",
    error: {
        type: "authentication_error",
        message: "Your current subscription does not have access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.",
    },
});

const LACKS = "Your current subscription does not have access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.";

test("a plan that does not cover the model is a refusal in the vendor's own words, before and after the proxy files the credential away", () => {
    for (const body of [AUTH_UNAVAILABLE, UPSTREAM_401]) {
        expect(routedRefusal(body)).toBe(LACKS);
        expect(transientUpstream(body)).toBe(false);
    }
});

// A sign-in the vendor turned down keeps its cause in the envelope, so it is never taken for a renewal under way.
test("a dead sign-in is a refusal, in the words the proxy carries for it", () => {
    const dead = "auth_unavailable: no auth available (providers=kimi, model=kimi-k3.1-pro; last upstream error: kimi: refresh token rejected (status 401))";
    expect(routedRefusal(dead)).toBe(dead);
    expect(transientUpstream(dead)).toBe(false);
});

test.each([
    ["overloaded", JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })],
    ["a cooling credential", JSON.stringify({ error: { code: "model_cooldown", message: "All credentials for model kimi-k3 are cooling down" } })],
    ["a bare gateway error", "502 Bad Gateway"],
    ["an empty body", ""],
])("%s keeps riding the retry ladder", (_case, body) => {
    expect(routedRefusal(body)).toBeUndefined();
});

// The same envelope the plan refusal above arrives in, wrapped around a failure that never reached the model. All
// three are verbatim from this sandbox's daemon log; the credential served other turns minutes either side of them.
const DNS_STALL =
    "unexpected status 503 Service Unavailable: auth_unavailable: no auth available (providers=codex, model=gpt-6-astra; " +
    'last upstream error: Post "https://chatgpt.com/backend-api/codex/responses": utls: dial upstream: dial tcp: ' +
    "lookup chatgpt.com on 127.0.0.11:53: read udp 127.0.0.1:36274->127.0.0.11:53: i/o timeout), url: http://127.0.0.1:8789/v1/responses";

const REFUSED_DIAL =
    "unexpected status 503 Service Unavailable: auth_unavailable: no auth available (providers=codex, model=gpt-6-astra; " +
    'last upstream error: Post "https://chatgpt.com/backend-api/codex/responses": utls: dial upstream: ' +
    "dial tcp 104.18.32.47:443: connect: connection refused), url: http://127.0.0.1:8789/v1/responses";

const NO_CAPACITY = JSON.stringify({
    type: "error",
    error: {
        type: "api_error",
        message:
            "auth_unavailable: no auth available (providers=antigravity, model=claude-opus-4-6-thinking; last upstream error: " +
            '{"error":{"code":503,"message":"No capacity available for model claude-opus-4-6-thinking on the server","status":"UNAVAILABLE"}})',
    },
});

// The vendor's generic 500 inside the same envelope: an outage, never the plan (one hid kimi-k3.1-pro from the picker
// for a day behind a Moonshot 500, 2026-12-18).
const UPSTREAM_500 = JSON.stringify({
    type: "error",
    error: {
        type: "api_error",
        message:
            "auth_unavailable: no auth available (providers=kimi, model=kimi-k3.1-pro; last upstream error: " +
            '{"error":{"code":500,"The server had an error while processing your request. Sorry about that!","type":"server_error"}})',
    },
});

// The envelope with no cause in it: the proxy was renewing Kimi's expired token, which landed a tenth of a second later.
// Read as the plan's, it ended a 45-minute turn with 66% of the allowance left (2026-12-28).
const RENEWING = JSON.stringify({
    type: "error",
    error: { type: "api_error", message: "auth_unavailable: no auth available (providers=kimi, model=kimi-k3.1-pro)" },
});

test.each([
    ["a token the proxy is renewing", RENEWING],
    ["a token the proxy is renewing, as Codex words it", "unexpected status 503 Service Unavailable: auth_unavailable: no auth available (providers=codex, model=gpt-6-astra)"],
    [
        "a renewal the vendor's sign-in server never answered",
        "auth_unavailable: no auth available (providers=kimi, model=kimi-k3.1-pro; last upstream error: kimi: refresh request failed: Post \"[redacted-url]\": unexpected status)",
    ],
    [
        "a renewal the vendor's sign-in server failed",
        "auth_unavailable: no auth available (providers=kimi, model=kimi-k3.1-pro; last upstream error: kimi: refresh failed with status 503: upstream unavailable)",
    ],
    ["a stalled name lookup", DNS_STALL],
    ["a refused dial", REFUSED_DIAL],
    ["an upstream with no capacity", NO_CAPACITY],
    ["a generic upstream 500", UPSTREAM_500],
])("%s wears the refusal envelope but keeps riding the retry ladder", (_case, body) => {
    expect(transientUpstream(body)).toBe(true);
    expect(routedRefusal(body)).toBeUndefined();
});

test("an endpoint is only routed when all three of its parts are there", () => {
    expect(routedEndpointOf({ kind: "routed", baseUrl: "http://127.0.0.1:8789", authToken: "t" }, "kimi-k3")).toEqual({
        baseUrl: "http://127.0.0.1:8789",
        authToken: "t",
        model: "kimi-k3",
    });
    // A native Claude turn: no endpoint, nothing to ask.
    expect(routedEndpointOf({ kind: "claude-oauth", token: "x" }, "kimi-k3")).toBeUndefined();
    expect(routedEndpointOf({ kind: "container" }, "kimi-k3")).toBeUndefined();
    expect(routedEndpointOf({ kind: "routed", baseUrl: "http://127.0.0.1:8789", authToken: "t" }, undefined)).toBeUndefined();
});

test("the probe asks the endpoint the smallest question there is, and reports what it refuses", async () => {
    let asked: { url: string; body: unknown } | undefined;
    const refusal = await probeRoutedEndpoint(
        { baseUrl: "http://127.0.0.1:8789/", authToken: "local-bearer", model: "kimi-k2.7-code-highspeed" },
        {
            fetchFn: (async (url: string, init: { body: string }) => {
                asked = { url, body: JSON.parse(init.body) };
                return { ok: false, text: () => Promise.resolve(AUTH_UNAVAILABLE) };
            }) as unknown as typeof fetch,
        },
    );
    expect(refusal).toContain("does not have access");
    expect(asked?.url).toBe("http://127.0.0.1:8789/v1/messages");
    expect(asked?.body).toMatchObject({ model: "kimi-k2.7-code-highspeed", max_tokens: 1 });
});

// A probe without them is refused by a gateway that is signed in to by a header, and ended turns it was serving.
test("the probe carries the endpoint's own headers, and no empty key where it has none", async () => {
    let sent: Record<string, string> = {};
    const fetchFn = (async (_url: string, init: { headers: Record<string, string> }) => {
        sent = init.headers;
        return { ok: true, text: () => Promise.resolve("") };
    }) as unknown as typeof fetch;
    await probeRoutedEndpoint({ baseUrl: "http://relay.test", authToken: "", headers: { "X-Team": "core" }, model: "m" }, { fetchFn });
    expect(sent).toEqual({ "content-type": "application/json", "anthropic-version": "2023-06-01", "X-Team": "core" });
});

test("an endpoint that answers, or cannot be reached, is no refusal", async () => {
    const endpoint = { baseUrl: "http://127.0.0.1:8789", authToken: "t", model: "kimi-k3" };
    for (const answer of [Promise.resolve({ ok: true, text: () => Promise.resolve("") }), Promise.reject(new Error("ECONNREFUSED"))]) {
        expect(await probeRoutedEndpoint(endpoint, { fetchFn: (() => answer) as unknown as typeof fetch })).toBeUndefined();
    }
});

/* Asked for the words a loop kept back: whatever the endpoint says when it turns the request away, in each shape Z.ai uses.
   The dead key on Responses is what api.z.ai answered live on 2026-12-22: HTTP 200, no stream, an error inside. */
describe("asking an endpoint why it refused", () => {
    const ENDPOINT = { baseUrl: "https://api.z.test/api/v1", authToken: "key", model: "glm-5.4" };
    const answering = (body: unknown, status: number) => {
        const asked: { url: string; body: unknown }[] = [];
        const fetchFn = (async (url: string, init?: RequestInit) => {
            asked.push({ url, body: JSON.parse(String(init?.body)) });
            return Response.json(body, { status });
        }) as unknown as typeof fetch;
        return { asked, fetchFn };
    };

    test("goes to the wire the loop was refused on, and hands back the vendor's sentence", async () => {
        const said = "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00";
        const { asked, fetchFn } = answering({ error: { code: "1310", message: said } }, 429);
        expect(await askRefusal(ENDPOINT, { wire: "openai-responses", fetchFn })).toBe(said);
        expect(asked).toEqual([{ url: "https://api.z.test/api/v1/responses", body: { model: "glm-5.4", max_output_tokens: 16, input: "ping", store: false } }]);
    });

    test("reads a refusal served as a success, and nothing into an answer", async () => {
        const refused = answering({ code: 1000, msg: "身份验证失败。", success: false }, 200);
        expect(await askRefusal(ENDPOINT, { wire: "openai-responses", fetchFn: refused.fetchFn })).toBe("身份验证失败。");
        const served = answering({ id: "resp_1", output: [] }, 200);
        expect(await askRefusal(ENDPOINT, { wire: "openai-responses", fetchFn: served.fetchFn })).toBeUndefined();
    });

    // Meta's own body for one (read live 2026-12-22): its sentence alone read as the plan lacking the model.
    test("keeps a dead key's name where only the body's code gives it", async () => {
        const { fetchFn } = answering({ error: { code: "invalid_api_key", message: "Unauthorized", type: "authentication_error" } }, 401);
        expect(await probeRoutedEndpoint(ENDPOINT, { fetchFn })).toBe("Unauthorized: invalid API key");
    });
});
