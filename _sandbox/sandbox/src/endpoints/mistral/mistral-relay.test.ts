import type { AppEnv } from "../../app-env.js";
import { Hono } from "hono";
import { z } from "zod";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { endpointConfigOf } from "../local-model.js";
import { mistralRelay, mistralRelayBase } from "./mistral-relay.js";

// The door the translator's Mistral requests pass through: who it opens to, what goes on to Mistral, and what comes back.

interface Sent {
    readonly url: string;
    readonly headers: Headers;
    readonly body: unknown;
}

const MISTRAL = { baseUrl: "https://api.mistral.ai/v1", protocol: "openai" as const, apiKey: "fixture-key" };
const CARDS = [
    { id: "mistral", kind: "endpoint" as const, config: MISTRAL },
    { id: "eu", kind: "endpoint" as const, config: { ...MISTRAL, baseUrl: "https://api.eu.mistral.ai", apiKey: "eu-key" } },
    { id: "keyless", kind: "endpoint" as const, config: { baseUrl: MISTRAL.baseUrl, protocol: "openai" as const } },
    { id: "lab", kind: "endpoint" as const, config: { baseUrl: "http://lab.test/v1", protocol: "openai" as const, apiKey: "lab-key" } },
];

const relayTo = (answer: () => Response | Promise<Response>) => {
    const sent: Sent[] = [];
    const fetchImpl = Object.assign(
        async (url: string | URL | Request, init?: RequestInit) => {
            sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(z.string().parse(init?.body)) });
            return answer();
        },
        { preconnect: () => undefined },
    );
    const sandbox = services({
        capabilities: memoryCapabilitiesStore(CARDS),
        endpointModels: {
            models: async () => ({
                models: [
                    { id: "mistral-large-4-0", label: "mistral-large-4-0", badges: ["reasoning"] },
                    { id: "ministral-8b-latest", label: "ministral-8b-latest", foldedInto: "ministral-8b-2512" },
                ],
                default: "mistral-large-4-0",
            }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    const app = new Hono<AppEnv>().post("/mistral-relay/:id/v1/chat/completions", mistralRelay(sandbox, fetchImpl));
    const ask = (id: string, key: string | undefined, body: unknown = { model: "mistral-large-4-0", messages: [{ role: "user", content: "hi" }] }) =>
        app.request(`/mistral-relay/${id}/v1/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", "accept-encoding": "gzip", ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) },
            body: JSON.stringify(body),
        });
    return { ask, sent };
};

test("a turn goes on to Mistral as it takes one, under the endpoint's own key, and its answer streams back as it came", async () => {
    const stream = 'data: {"choices":[{"index":0,"delta":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"hm"}]}]}}]}\n\ndata: [DONE]\n\n';
    const { ask, sent } = relayTo(() => new Response(stream, { headers: { "content-type": "text/event-stream", "content-encoding": "identity" } }));
    const answer = await ask("mistral", "fixture-key", {
        model: "mistral-large-4-0",
        stream: true,
        reasoning_effort: "high",
        messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello.", reasoning_content: "greet" }, { role: "user", content: "more" }],
    });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    expect(await answer.text()).toBe(stream);
    expect(sent.map(({ url, headers }) => [url, headers.get("authorization")])).toEqual([["https://api.mistral.ai/v1/chat/completions", "Bearer fixture-key"]]);
    expect(sent[0]?.body).toEqual({
        model: "mistral-large-4-0",
        stream: true,
        reasoning_effort: "high",
        messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: [{ type: "thinking", thinking: [{ type: "text", text: "greet" }] }, { type: "text", text: "Hello." }] },
            { role: "user", content: "more" },
        ],
    });
});

test("a model that takes no effort is sent none, by its other id too", async () => {
    const { ask, sent } = relayTo(() => Response.json({ choices: [] }));
    await ask("mistral", "fixture-key", { model: "ministral-8b-latest", reasoning_effort: "medium", messages: [] });
    // One the catalog does not hold is one nothing is known of.
    await ask("mistral", "fixture-key", { model: "unheard-of", reasoning_effort: "medium", messages: [] });
    expect(sent.map(({ body }) => body)).toEqual([{ model: "ministral-8b-latest", messages: [] }, { model: "unheard-of", messages: [] }]);
});

test("a regional key's requests stay in its region", async () => {
    const { ask, sent } = relayTo(() => Response.json({ choices: [] }));
    expect((await ask("eu", "eu-key")).status).toBe(200);
    expect(sent.map(({ url }) => url)).toEqual(["https://api.eu.mistral.ai/v1/chat/completions"]);
});

// The daemon's address is public, so nothing leaves on an owner's key for a caller that does not hold it.
test("the door opens to the endpoint's own key alone, and says the same of every other", async () => {
    const { ask, sent } = relayTo(() => Response.json({}));
    const refused = await Promise.all([ask("mistral", undefined), ask("mistral", "guess"), ask("mistral", "eu-key"), ask("nowhere", "fixture-key"), ask("lab", "lab-key"), ask("keyless", undefined), ask("keyless", "")]);
    expect(refused.map(({ status }) => status)).toEqual(refused.map(() => 401));
    expect(new Set(await Promise.all(refused.map((answer) => answer.text()))).size).toBe(1);
    expect(sent).toEqual([]);
});

test("Mistral's refusal comes back in its own words, and one that never answered is a 502", async () => {
    const said = { object: "error", message: "Rate limit exceeded", type: "rate_limited", code: "1300" };
    const refused = await relayTo(() => Response.json(said, { status: 429, headers: { "retry-after": "3" } })).ask("mistral", "fixture-key");
    expect([refused.status, refused.headers.get("retry-after"), await refused.json()]).toEqual([429, "3", said]);
    const dead = await relayTo(() => Promise.reject(new TypeError("fetch failed"))).ask("mistral", "fixture-key");
    expect(dead.status).toBe(502);
    expect(await dead.json()).toMatchObject({ message: expect.stringContaining("fetch failed") });
});

test("only a Mistral endpoint with a key is sent through the relay", () => {
    const bases = CARDS.map((card) => {
        const config = endpointConfigOf(card);
        return [card.id, config === undefined ? undefined : mistralRelayBase({ config: { ...services().config } }, card.id, config)] as const;
    });
    const port = services().config.sandbox.port;
    expect(Object.fromEntries(bases)).toEqual({
        mistral: `http://127.0.0.1:${String(port)}/mistral-relay/mistral/v1`,
        eu: `http://127.0.0.1:${String(port)}/mistral-relay/eu/v1`,
        keyless: undefined,
        lab: undefined,
    });
});
