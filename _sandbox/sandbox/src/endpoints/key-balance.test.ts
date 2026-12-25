import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { createKeyBalances } from "./key-balance.js";

// The vendors as a key reaches them: each URL answers its own body, every other one 404s, and every ask is counted.
const vendor = (answers: Readonly<Record<string, unknown>>) => {
    const asked: { url: string; authorization: string | null }[] = [];
    const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
        asked.push({ url, authorization: new Headers(init.headers).get("authorization") });
        const body = answers[url];
        return body === undefined ? new Response("", { status: 404 }) : Response.json(body);
    };
    return { asked, fetchImpl };
};

const key = (baseUrl: string, apiKey = "sk-test"): EndpointConfig => ({ baseUrl, protocol: "openai", apiKey });
const MOONSHOT = "https://api.moonshot.ai/v1/users/me/balance";
const DEEPSEEK = "https://api.deepseek.com/user/balance";
const OPENROUTER = "https://openrouter.ai/api/v1/key";

test.each([
    ["Moonshot's available balance", "https://api.moonshot.ai/v1", MOONSHOT, { data: { available_balance: 49.58, cash_balance: 3 } }, { remaining: 49.58, currency: "USD" }],
    [
        "DeepSeek's dollars where the account holds any",
        "https://api.deepseek.com/v1",
        DEEPSEEK,
        { balance_infos: [{ currency: "CNY", total_balance: "110.00" }, { currency: "USD", total_balance: "12.50" }] },
        { remaining: 12.5, currency: "USD" },
    ],
    ["DeepSeek's first currency otherwise", "https://api.deepseek.com/v1", DEEPSEEK, { balance_infos: [{ currency: "CNY", total_balance: "110.00" }] }, { remaining: 110, currency: "CNY" }],
    ["an OpenRouter key's own cap", "https://openrouter.ai/api/v1", OPENROUTER, { data: { limit: 20, limit_remaining: 7.25, effective_budget: null } }, { remaining: 7.25, currency: "USD", limit: 20 }],
    [
        "the OpenRouter budget that refuses the key first",
        "https://openrouter.ai/api/v1",
        OPENROUTER,
        { data: { limit: 20, limit_remaining: 7.25, effective_budget: { limit_usd: 5, remaining_usd: 1, resets_at: "2026-11-07T00:00:00Z" } } },
        { remaining: 1, currency: "USD", limit: 5, resetsAt: Date.parse("2026-11-07T00:00:00Z") / 1000 },
    ],
    ["nothing for an uncapped OpenRouter key", "https://openrouter.ai/api/v1", OPENROUTER, { data: { limit: null, limit_remaining: null } }, undefined],
    // Never a zero.
    ["nothing from a garbled answer", "https://api.moonshot.ai/v1", MOONSHOT, { error: { message: "nope" } }, undefined],
    ["nothing from a refusal", "https://api.moonshot.ai/v1", "https://elsewhere.test", {}, undefined],
])("reads %s", async (_name, baseUrl, url, body, expected) => {
    const read = await createKeyBalances(vendor({ [url]: body }).fetchImpl, () => 1000).read("card", key(baseUrl));
    expect(read).toEqual(expected === undefined ? undefined : { ...expected, measuredAt: 1000 });
});

// Anthropic's and OpenAI's keys are refused their billing, and a server of the owner's has none: no vendor is asked.
test("asks nothing of a vendor that tells its keys nothing, of a server of the owner's, or without a key", async () => {
    const { asked, fetchImpl } = vendor({});
    const balances = createKeyBalances(fetchImpl);
    await balances.read("openai", key("https://api.openai.com/v1"));
    await balances.read("ollama", key("http://host.docker.internal:11434/v1"));
    await balances.read("moonshot", { baseUrl: "https://api.moonshot.ai/v1", protocol: "openai" });
    expect(asked).toEqual([]);
});

// Held half a minute so a picker and a composer opened together share one read, and never across a replaced key.
test("holds a reading briefly, per key", async () => {
    const { asked, fetchImpl } = vendor({ [MOONSHOT]: { data: { available_balance: 3 } } });
    let now = 0;
    const balances = createKeyBalances(fetchImpl, () => now);
    const read = (apiKey: string) => balances.read("moonshot", key("https://api.moonshot.ai/v1", apiKey));
    await read("sk-1");
    await read("sk-1");
    await read("sk-replaced");
    now = 31_000;
    await read("sk-1");
    expect(asked.map((ask) => ask.authorization)).toEqual(["Bearer sk-1", "Bearer sk-replaced", "Bearer sk-1"]);
});
