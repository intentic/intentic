import type { ProviderRefusal, TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { z } from "zod";
import { signedPayloads } from "../../../auth/signed-payload.js";
import type { RefusalAnswer } from "../../../usage/provider-refusals.js";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { pino } from "pino";
import type { AppEnv } from "../../../app-env.js";
import { memoryProviderRefusalStore } from "../../../usage/provider-refusals.js";
import type { ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { opt } from "../../../opt.js";
import { ownerWaitsOnAll } from "../accounts/placement.js";
import { createTranslatorGateway, pinnedCandidates } from "../translator-gateway.js";
import { accountPrefix } from "../translator-prefixes.js";
import { translatorGatewaySessionsFrom } from "../translator-gateway-session.js";

// The gateway end to end over a stand-in translator: a request naming a model is placed on the best of the provider's
// accounts by its prefix, a spent allowance is filed under the account that gave it before the next is tried, and the
// answer that comes back whole settles that account. Ranking runs on the real verdict over an in-memory ledger, and every
// address is a real session signed under an in-memory key.

const TOKEN = "local-bearer";
const MODEL = "gemini-3.8-flash-high";
const A = "a.json";
const B = "b.json";
// Google's own body for a spent Antigravity allowance, as the translator hands it on.
const QUOTA = { error: { code: 429, message: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 152h53m11s." } };
const QUOTA_SECONDS = 152 * 3600 + 53 * 60 + 11;
const STREAM = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n';
const KEY = Buffer.alloc(32, 7);
const LOOPBACK = "http://127.0.0.1:7777";

const sse = (): Response => new Response(STREAM, { headers: { "content-type": "text/event-stream" } });
const quota = (): Response => Response.json(QUOTA, { status: 429, headers: { "x-upstream": "google" } });

interface Seen {
    readonly url: string;
    readonly model: string | undefined;
    readonly body: string;
    readonly headers: Headers;
}

// The translator, answering each request by the model it names.
const translator = (answer: (model: string | undefined) => Response) => {
    const seen: Seen[] = [];
    // SAFETY: the gateway calls fetch with a URL and an init alone, which is all this stand-in answers.
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
        const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
        // SAFETY: every body these tests send is a JSON object, or nothing.
        const model = body === "" ? undefined : (JSON.parse(body) as { readonly model?: string }).model;
        seen.push({ url: String(input), model, body, headers: new Headers(init?.headers) });
        return answer(model);
    }) as typeof fetch;
    return { seen, fetchFn };
};

// `seed` is what the ledger holds before the first request; `covers` the gateway's reading of what an answer proves open.
interface HarnessOptions {
    readonly seed?: readonly ProviderRefusal[];
    readonly covers?: (provider: string, account: string, model: string) => Promise<(other: string) => boolean>;
    // The Google accounts connected, best first; two unless a test needs more.
    readonly accounts?: readonly string[];
    // The models the translator routes to each account, where a test names them (TranslatorAccount.models).
    readonly models?: Readonly<Record<string, readonly string[]>>;
    // The gateway's clock, where a test moves time.
    readonly now?: () => number;
    // The accounts whose owner the provider is waiting on, as their rows read (translator-verification.ts).
    readonly unverified?: readonly string[];
    // The accounts the translator is resting, each until an instant in epoch seconds, as their rows read.
    readonly resting?: Readonly<Record<string, number>>;
}

const harness = (answer: (model: string | undefined) => Response, options: HarnessOptions = {}) => {
    const ledger = memoryProviderRefusalStore({ gemini: options.seed ?? [] });
    const settled: [string, RefusalAnswer][] = [];
    const reread: [string, string][] = [];
    const providerRefusals = {
        ...ledger,
        settle: async (provider: string, settledAnswer: RefusalAnswer) => {
            settled.push([provider, settledAnswer]);
            await ledger.settle(provider, settledAnswer);
        },
    };
    // Two Google accounts with nothing known against either, each known to the translator by its prefix.
    const deps = unstubbed<ServiceabilityDeps>("services", {
        providerRefusals,
        // The verdict's state lines are not what these tests read.
        logger: pino({ level: "silent" }),
        providerAccounts: async () => [],
        cliProxy: unstubbed<ServiceabilityDeps["cliProxy"]>("cliProxy", {
            accounts: async () => ({
                codex: [],
                grok: [],
                kimi: [],
                gemini: (options.accounts ?? [A, B]).map((name) => {
                    const row: TranslatorAccount = { name, label: `${name}@example.com` };
                    if (options.unverified?.includes(name) === true) {
                        row.cooling = { reason: "Verify your account to continue.", verify: "https://accounts.google.com/v3/signin/continue?plt=x" };
                    }
                    const until = options.resting?.[name];
                    if (until !== undefined) {
                        row.cooling = { reason: "The usage limit has been reached", until };
                    }
                    const models = options.models?.[name];
                    if (models !== undefined) {
                        row.models = [...models];
                    }
                    return row;
                }),
            }),
            accountPrefix: (name: string) => accountPrefix(name),
        }),
    });
    const upstream = translator(answer);
    const warned: string[] = [];
    const said: string[] = [];
    const unrouted: string[] = [];
    const offPlan: [string, string][] = [];
    const answeredCalls: [string, string, string, number][] = [];
    const verificationWanted: [string, string][] = [];
    const gateway = createTranslatorGateway({
        translator: { url: "http://127.0.0.1:8789/", token: TOKEN },
        loopbackBase: LOOPBACK,
        sessions: translatorGatewaySessionsFrom(async () => KEY),
        candidates: (provider, model) => pinnedCandidates(deps, provider, model),
        refusals: providerRefusals,
        covers: options.covers,
        answered: async (provider, account, model, askedAt) => void answeredCalls.push([provider, account, model, askedAt]),
        reread: (provider, account) => reread.push([provider, account]),
        unrouted: (_provider, account) => unrouted.push(account),
        offPlan: (_provider, account, model) => offPlan.push([account, model]),
        verificationWanted: async (_provider, account, refusal) => {
            verificationWanted.push([account, refusal]);
            return true;
        },
        awaitingOwner: (provider, model) => ownerWaitsOnAll(deps, provider, model),
        logger: { info: (_fields: object, message?: string) => said.push(message ?? ""), warn: (_fields: object, message?: string) => warned.push(message ?? "") },
        fetch: upstream.fetchFn,
        ...opt("now", options.now),
    });
    const app = new Hono<AppEnv>();
    app.all("/translator-gateway/:session/*", gateway.route);
    // `path` is what follows the provider's own address, as a loop configured with it would ask; `session` replaces it.
    const send = async (
        path: string,
        init: { readonly body?: object; readonly headers?: Record<string, string>; readonly method?: string; readonly session?: string } = {},
    ) => {
        const base = init.session ?? new URL(await gateway.baseUrlFor("gemini")).pathname.split("/").at(-1) ?? "";
        const request: RequestInit = {
            method: init.method ?? "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...init.headers },
        };
        if (init.body !== undefined) {
            request.body = JSON.stringify(init.body);
        }
        return app.request(`/translator-gateway/${base}${path}`, request);
    };
    return { ledger, settled, answeredCalls, reread, warned, said, unrouted, offPlan, verificationWanted, gateway, upstream, send };
};

const chat = { model: MODEL, stream: true, messages: [{ role: "user", content: "hi" }] };
const filed = async (ledger: ReturnType<typeof memoryProviderRefusalStore>): Promise<readonly ProviderRefusal[]> => (await ledger.onFile())["gemini"] ?? [];

test("a spent account is filed under its own name, and the request is answered by the next", async () => {
    const { ledger, settled, reread, gateway, upstream, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? quota() : sse()));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe(STREAM);
    // Each account asked for by its own prefix, best first, on the translator's own path, with the loop's own bearer.
    expect(upstream.seen.map(({ url, model }) => [url, model])).toStrictEqual([
        ["http://127.0.0.1:8789/v1/chat/completions", `${accountPrefix(A)}/${MODEL}`],
        ["http://127.0.0.1:8789/v1/chat/completions", `${accountPrefix(B)}/${MODEL}`],
    ]);
    expect(upstream.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(upstream.seen[0]?.headers.get("accept-encoding")).toBe("identity");
    // The rest of the body goes as it came.
    expect(JSON.parse(upstream.seen[1]?.body ?? "{}")).toStrictEqual({ ...chat, model: `${accountPrefix(B)}/${MODEL}` });

    const refusals = await filed(ledger);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ kind: "limit", account: A, model: MODEL, message: QUOTA.error.message });
    expect(Math.abs((refusals[0]?.resetsAt ?? 0) - (Date.now() / 1000 + QUOTA_SECONDS))).toBeLessThan(5);
    expect(refusals.filter((refusal) => refusal.account === undefined)).toStrictEqual([]);
    expect(reread).toStrictEqual([["gemini", A]]);
    expect(gateway.attributedAt("gemini", MODEL)).toBe(refusals[0]?.at);
    // The answer came whole, so it settles what the account that gave it had refused of the model.
    expect(settled).toStrictEqual([["gemini", { account: B, model: MODEL, askedAt: expect.any(Number) }]]);
});

test("every account refused: the loop gets the last refusal exactly as it came, and each is filed under its own name", async () => {
    const { ledger, settled, send } = harness(() => quota());

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(response.headers.get("x-upstream")).toBe("google");
    expect(await response.json()).toStrictEqual(QUOTA);
    expect((await filed(ledger)).map((refusal) => refusal.account).toSorted()).toStrictEqual([A, B]);
    expect(settled).toStrictEqual([]);
});

// Google's answer when it is slowing requests down rather than refusing an allowance: the bare RESOURCE_EXHAUSTED, which
// names no reset, while the account's own reading shows most of its Gemini pool left.
const THROTTLE = { error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } };
const throttle = (): Response => Response.json(THROTTLE, { status: 429, headers: { "x-upstream": "google" } });

// 2026-11-14: a throttle on Gemini 3.8 Flash was filed against all 31 Google accounts in turn, each re-read and answered
// by its own reading, about four hundred ready → spent → ready flips in an afternoon.
test("a throttle is filed against no account and re-reads none: the loop gets it back to retry", async () => {
    const { ledger, reread, settled, said, gateway, upstream, send } = harness(() => throttle());

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await response.json()).toStrictEqual(THROTTLE);
    // Another account may not be throttled, so the next one was asked too.
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(reread).toStrictEqual([]);
    expect(settled).toStrictEqual([]);
    expect(gateway.attributedAt("gemini", MODEL)).toBeUndefined();
    expect(gateway.throttledAt("gemini", MODEL)).toBeTypeOf("number");
    expect(said).toContain("translator gateway: the provider is throttling this model, not refusing an allowance; the loop retries on its own backoff");
});

test("a throttled request is asked of a few accounts, not the whole fleet", async () => {
    const accounts = ["a.json", "b.json", "c.json", "d.json", "e.json"];
    const { upstream, send } = harness(() => throttle(), { accounts });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(upstream.seen).toHaveLength(3);
});

test("an account throttled is passed for the next, and the answer settles nothing it did not refuse", async () => {
    const { ledger, reread, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? throttle() : sse()));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(STREAM);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(reread).toStrictEqual([]);
});

// 2026-11-21: every Google account read 100% left, so every request went to the same first accounts in the translator's
// order; the first three answered every retry with a throttle while 25 others answered at once.
test("accounts that throttled a model are asked last for it on the next request, until an answer or their rest runs out", async () => {
    const accounts = ["a.json", "b.json", "c.json", "d.json", "e.json"];
    const throttling = new Set(["a.json", "b.json", "c.json"].map((name) => `${accountPrefix(name)}/${MODEL}`));
    let clock = 1_000_000;
    const { upstream, send } = harness((model) => (throttling.has(model ?? "") ? throttle() : sse()), { accounts, now: () => clock });

    expect((await send("/v1/chat/completions", { body: chat })).status).toBe(429);
    upstream.seen.length = 0;

    // The loop's retry starts past the three that throttled, and is answered.
    const retried = await send("/v1/chat/completions", { body: chat });
    expect(retried.status).toBe(200);
    expect(await retried.text()).toBe(STREAM);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix("d.json")}/${MODEL}`]);

    // Once the rest has run out, the ranking's own order is back.
    clock += 10 * 60_000;
    upstream.seen.length = 0;
    throttling.clear();
    await (await send("/v1/chat/completions", { body: chat })).text();
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix("a.json")}/${MODEL}`]);
});

test("the next request goes first to the account that answered, not the one that throttled before it", async () => {
    const accounts = ["a.json", "b.json"];
    let clock = 1_000_000;
    const { upstream, send } = harness((model) => (model === `${accountPrefix("a.json")}/${MODEL}` ? throttle() : sse()), { accounts, now: () => clock });

    // a throttles; b answers and is clear.
    await (await send("/v1/chat/completions", { body: chat })).text();
    clock += 1000;
    upstream.seen.length = 0;
    await (await send("/v1/chat/completions", { body: chat })).text();

    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix("b.json")}/${MODEL}`]);
});

// The translator answers for a credential it is resting on this model without asking the provider: that bench is on its
// listing of the account already (modelCooldowns), so nothing is filed, and resting accounts are not throttles to count.
test("the translator's own bench is moved past, filed nowhere", async () => {
    const bench = { error: { code: "model_cooldown", message: `All credentials for model ${MODEL} are cooling down`, reset_seconds: 40 } };
    const { ledger, reread, gateway, send } = harness((model) =>
        model === `${accountPrefix(A)}/${MODEL}` ? Response.json(bench, { status: 429 }) : sse(),
    );

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(reread).toStrictEqual([]);
    expect(gateway.throttledAt("gemini", MODEL)).toBeUndefined();
});

// An allowance a workspace's owner grants is one no usage reading measures (failure-sentences.ts
// isAdminGrantedAllowanceText): filed as an ordinary window, the account's next reading with room answered it, and the
// next request on the account was refused the same way. Filed as the turn's own path files it, `unmetered`.
test("a workspace's spend cap is filed as an allowance no reading measures", async () => {
    const cap = { error: { type: "usage_limit_reached", message: "You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue." } };
    const { ledger, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? Response.json(cap, { status: 429 }) : sse()));

    await (await send("/v1/chat/completions", { body: chat })).text();

    expect(await filed(ledger)).toMatchObject([{ kind: "limit", account: A, model: MODEL, unmetered: true }]);
});

// A provider that names a reset hours out has spent the allowance, whatever words it used.
test("a 429 naming a reset past a retry's is a spent allowance, filed with that reset", async () => {
    const spent = { error: { code: 429, message: "Too many requests.", reset_seconds: 3 * 3600 } };
    const { ledger, reread, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? Response.json(spent, { status: 429 }) : sse()));

    await (await send("/v1/chat/completions", { body: chat })).text();

    expect(await filed(ledger)).toMatchObject([{ kind: "limit", account: A, model: MODEL }]);
    expect(reread).toStrictEqual([["gemini", A]]);
});

test("an address minted for a provider is the gateway's own, on the loopback, and names only that provider", async () => {
    const { gateway } = harness(() => sse());
    const base = await gateway.baseUrlFor("codex");
    expect(base.startsWith(`${LOOPBACK}/translator-gateway/`)).toBe(true);
    expect(await translatorGatewaySessionsFrom(async () => KEY).verify(base.split("/").at(-1) ?? "")).toBe("codex");
});

// The bearer is a constant every image bakes in, and this door is on the server the public address reaches: an address
// this daemon did not sign is answered as no address, bearer or not.
test("the bearer with no session, a forged one, or one for a provider with nothing behind it is answered as no address", async () => {
    const { upstream, send } = harness(() => sse());
    const elsewhere = await translatorGatewaySessionsFrom(async () => Buffer.alloc(32, 9)).sign("gemini");
    const claude = await signedPayloads(async () => KEY, z.object({ p: z.string() }), { domain: "translator-gateway:" }).sign({ p: "claude" });
    const undomained = await signedPayloads(async () => KEY, z.object({ p: z.string() })).sign({ p: "gemini" });

    for (const session of ["nothing", elsewhere, claude, undomained]) {
        const response = await send("/v1/chat/completions", { body: chat, session });
        expect(response.status).toBe(404);
    }
    expect(upstream.seen).toStrictEqual([]);
});

test("a request without the translator's bearer is turned away before anything reaches it", async () => {
    const { upstream, send } = harness(() => sse());

    expect((await send("/v1/chat/completions", { body: chat, headers: { authorization: "Bearer someone-else" } })).status).toBe(401);
    expect((await send("/v1/chat/completions", { body: chat, headers: { authorization: "" } })).status).toBe(401);
    expect(upstream.seen).toStrictEqual([]);
});

test("a request naming no model goes through unpinned", async () => {
    const { ledger, settled, upstream, send } = harness(() => sse());
    const unnamed = { messages: [{ role: "user", content: "hi" }] };

    expect((await send("/v1/chat/completions", { body: unnamed })).status).toBe(200);
    expect((await send("/v1/models", { method: "GET" })).status).toBe(200);

    expect(upstream.seen.map(({ url, body }) => [url, body])).toStrictEqual([
        ["http://127.0.0.1:8789/v1/chat/completions", JSON.stringify(unnamed)],
        ["http://127.0.0.1:8789/v1/models", ""],
    ]);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(settled).toStrictEqual([]);
});

test("a prefix the translator does not route yet sends the request unpinned rather than failing it", async () => {
    const unknownModel = (model: string | undefined): Response =>
        Response.json({ error: { message: `unknown provider for model ${model ?? ""}`, type: "invalid_request_error", code: "model_not_found" } }, { status: 400 });
    const { ledger, upstream, send, unrouted, said } = harness((model) => (model === MODEL ? sse() : unknownModel(model)));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`, MODEL]);
    expect(await filed(ledger)).toStrictEqual([]);
    // Each account turned away has its model list re-read, and the request that found no account says so.
    expect(unrouted).toStrictEqual([A, B]);
    expect(said.filter((line) => line.startsWith("translator gateway: no account would take the request"))).toHaveLength(1);
});

// 2026-11-19: two ChatGPT Free sign-ins with all their allowance read ready for Sol, which their plan does not include, and
// were asked for it ahead of the one account that runs it.
test("an account whose plan does not include the model is never asked for it", async () => {
    const { upstream, send } = harness(() => sse(), { models: { [A]: ["gemini-3.1-flash-lite"], [B]: [MODEL, "gemini-3.1-flash-lite"] } });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`]);
});

// 2026-11-20: the translator listed GPT-6.1-Terra for two ChatGPT Free sign-ins, ChatGPT refused it on both in these
// words, and the gateway handed the first refusal straight back, never asking the next account, and kept no note of it.
const notOnPlan = (model: string | undefined): Response =>
    Response.json(
        {
            error: {
                type: "invalid_request_error",
                code: "model_not_found",
                message: `The '${(model ?? "").split("/").at(-1) ?? ""}' model is not supported when using Codex with a ChatGPT account.`,
            },
        },
        { status: 400 },
    );
// The translator's own answer once it has rested a credential on that refusal, relaying it as the last upstream error.
const restedOnIt = (model: string | undefined): Response =>
    Response.json(
        { error: { message: `auth_unavailable: no auth available (providers=codex, model=${model ?? ""}; last upstream error: model_not_found: The model is not supported)` } },
        { status: 503 },
    );

test("an account the provider says lacks the model on its plan is passed for the next, filed nowhere, and noted off its list", async () => {
    const { ledger, upstream, send, offPlan, reread } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? notOnPlan(model) : sse()));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
    expect(offPlan).toStrictEqual([[A, MODEL]]);
    // Not the account's allowance: nothing on the ledger, nothing re-read.
    expect(await filed(ledger)).toStrictEqual([]);
    expect(reread).toStrictEqual([]);
});

test("every account's plan lacks the model: the loop gets the provider's own words, never an unpinned retry", async () => {
    const { upstream, send, offPlan, said } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? notOnPlan(model) : restedOnIt(model)));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(503);
    expect(await response.text()).toContain("model_not_found");
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
    expect(offPlan).toStrictEqual([
        [A, MODEL],
        [B, MODEL],
    ]);
    expect(said.filter((line) => line.startsWith("translator gateway: no account would take the request"))).toHaveLength(1);
});

/* THE ACCOUNT THAT HAS THE MODEL SPEAKS LAST, NOT ONE WHOSE PLAN LACKS IT. On 2026-12-20 GPT-6 Chat Thinking was on the
   Team sign-in's plan alone, the Team one was benched until its allowance came back, and both Free sign-ins, which the
   translator listed the model for, were asked and refused it as off their plan: the loop got that refusal and the turn
   failed as a model ChatGPT does not support, where it should have waited for the Team allowance. */
test("every account asked lacks the model on its plan: the one held back that has it is asked, and its bench is what the loop gets", async () => {
    const C = "c.json";
    const until = Math.floor(Date.now() / 1000) + 1_800;
    const { gateway, upstream, send, offPlan } = harness(
        (model) => (model === `${accountPrefix(C)}/${MODEL}` ? benchFor(1_800) : notOnPlan(model)),
        { accounts: [A, B, C], resting: { [C]: until } },
    );

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await response.text()).toContain("model_cooldown");
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([
        `${accountPrefix(A)}/${MODEL}`,
        `${accountPrefix(B)}/${MODEL}`,
        `${accountPrefix(C)}/${MODEL}`,
    ]);
    expect(offPlan).toStrictEqual([
        [A, MODEL],
        [B, MODEL],
    ]);
    expect(gateway.benchedAt("gemini", MODEL)).toBeTypeOf("number");
});

test("an account held back is never asked once the round met anything but a plan lacking the model", async () => {
    const C = "c.json";
    const until = Math.floor(Date.now() / 1000) + 1_800;
    const { upstream, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? notOnPlan(model) : model === `${accountPrefix(B)}/${MODEL}` ? quota() : benchFor(1_800)), {
        accounts: [A, B, C],
        resting: { [C]: until },
    });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await response.json()).toStrictEqual(QUOTA);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
});

// Kimi words a plan that lacks a model its own way, and the translator relays it in its envelope once it has rested the
// credential, or as the upstream's 401 before then (both verbatim from this sandbox's translator, routed-refusal.test.ts).
// Read as anything but the plan, the loop got it as it came and the turn failed while another account's plan had the model.
const kimiPlanLacks = (model: string | undefined): Response =>
    Response.json(
        {
            type: "error",
            error: {
                type: "api_error",
                message: `auth_unavailable: no auth available (providers=kimi, model=${model ?? ""}; last upstream error: authentication_error: Your current subscription does not have access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans.)`,
            },
        },
        { status: 503 },
    );
const kimiUpstream401 = (): Response =>
    Response.json(
        { type: "error", error: { type: "authentication_error", message: "Your current subscription does not have access to kimi-for-coding-highspeed. Upgrade to higher-tier Kimi Code plans." } },
        { status: 401 },
    );

test("a plan that lacks the model in the provider's other words is passed for the next too, and noted off its list", async () => {
    for (const refusal of [kimiPlanLacks, kimiUpstream401]) {
        const { upstream, send, offPlan, ledger } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? refusal(model) : sse()));

        const response = await send("/v1/chat/completions", { body: chat });

        expect(response.status).toBe(200);
        expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
        expect(offPlan).toStrictEqual([[A, MODEL]]);
        expect(await filed(ledger)).toStrictEqual([]);
    }
});

// The same envelope wraps a failure that never reached the model; that is this minute's, not the plan's.
test("the translator's envelope around a stalled dial is no plan's refusal", async () => {
    const stalled = (): Response =>
        Response.json(
            {
                error: {
                    message:
                        'auth_unavailable: no auth available (providers=kimi, model=k; last upstream error: Post "https://api.kimi.com/coding/v1/messages": dial tcp: lookup api.kimi.com: i/o timeout)',
                },
            },
            { status: 503 },
        );
    const { upstream, send, offPlan } = harness(() => stalled());

    expect((await send("/v1/chat/completions", { body: chat })).status).toBe(503);
    expect(upstream.seen).toHaveLength(1);
    expect(offPlan).toStrictEqual([]);
});

// Google's own body for an account it stopped serving until its owner verifies it, as the translator hands it on.
const VERIFY = {
    error: {
        code: 403,
        message: "Verify your account to continue.",
        status: "PERMISSION_DENIED",
        details: [
            {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                reason: "VALIDATION_REQUIRED",
                metadata: { validation_url: "https://accounts.google.com/v3/signin/continue?plt=fresh&continue=https://developers.google.com/x" },
            },
        ],
    },
};
const verifyRefusal = (): Response => Response.json(VERIFY, { status: 403 });

test("an account Google wants its owner to verify is passed for the next, its ask kept, nothing filed against its allowance", async () => {
    const { ledger, upstream, send, verificationWanted, reread, warned } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? verifyRefusal() : sse()));

    const response = await send("/v1/chat/completions", { body: chat });

    // The turn is answered by the next account, where it used to fail on the first with Google's sentence.
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(STREAM);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(A)}/${MODEL}`, `${accountPrefix(B)}/${MODEL}`]);
    expect(verificationWanted).toStrictEqual([[A, JSON.stringify(VERIFY)]]);
    expect(warned).toContain("translator gateway: the provider wants this account's owner to verify it, trying the next");
    expect(await filed(ledger)).toStrictEqual([]);
    expect(reread).toStrictEqual([]);
});

test("every account waiting on its owner: the loop gets Google's own words, to name them", async () => {
    const { upstream, send, verificationWanted, said } = harness(() => verifyRefusal());

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(403);
    expect(await response.json()).toStrictEqual(VERIFY);
    expect(upstream.seen).toHaveLength(2);
    expect(verificationWanted.map(([account]) => account)).toStrictEqual([A, B]);
    expect(said.filter((line) => line.startsWith("translator gateway: no account would take the request"))).toHaveLength(1);
});

test("an account whose row waits on its owner is never asked", async () => {
    const { upstream, send } = harness(() => sse(), { unverified: [A] });

    expect((await send("/v1/chat/completions", { body: chat })).status).toBe(200);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`]);
});

// Sent unpinned, the translator picks the credential itself, and its own bench of an account Google wants verified
// lapses within the hour: the request could land on an account this sandbox has marked.
test("every account's row waits on its owner: nothing reaches the translator, and the loop gets Google's sentence to name them", async () => {
    const { upstream, send, said } = harness(() => verifyRefusal(), { unverified: [A, B] });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(403);
    expect(await response.json()).toStrictEqual({ type: "error", error: { type: "permission_error", message: "Verify your account to continue." } });
    expect(upstream.seen).toStrictEqual([]);
    expect(said).toContain("translator gateway: every account left waits on its owner's verification; answered with the provider's ask, not sent unpinned");
});

test("the one account that runs the model resting in the translator: the loop gets its bench, and the line names it", async () => {
    const bench = (): Response => Response.json({ error: { type: "model_cooldown", message: "All credentials are cooling down", reset_seconds: 7_000 } }, { status: 429 });
    const { ledger, upstream, send, said } = harness(() => bench(), { models: { [A]: ["gemini-3.1-flash-lite"], [B]: [MODEL] } });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`]);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(said.filter((line) => line.startsWith("translator gateway: no account would take the request"))).toHaveLength(1);
});

// A spent allowance this gateway filed names its account, and only an answer pinned to that account settles it: a ChatGPT
// allowance OpenAI reset early read empty while every forced Codex send went through unpinned (2026-11-13).
const DAY_S = 24 * 3600;
const spentOn = (account: string, at: number, model: string = MODEL): ProviderRefusal => ({
    at,
    kind: "limit",
    message: "You've hit your usage limit.",
    account,
    model,
    resetsAt: Math.floor(Date.now() / 1000) + DAY_S,
});

test("every account reads spent: the one refused longest ago is still asked, and its answer settles its refusal", async () => {
    const now = Date.now();
    const { ledger, settled, upstream, send } = harness(() => sse(), { seed: [spentOn(A, now - 60_000), spentOn(B, now - 120_000)] });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(STREAM);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`]);
    expect(settled).toStrictEqual([["gemini", { account: B, model: MODEL, askedAt: expect.any(Number) }]]);
    expect((await filed(ledger)).map((refusal) => refusal.account)).toStrictEqual([A]);
});

test("every account reads spent and is: each probe refuses, is filed again, and the loop gets the last refusal, never an unpinned retry", async () => {
    const now = Date.now();
    const { ledger, settled, upstream, send } = harness(() => quota(), { seed: [spentOn(A, now - 60_000), spentOn(B, now - 120_000)] });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`, `${accountPrefix(A)}/${MODEL}`]);
    expect((await filed(ledger)).every((refusal) => refusal.at >= now)).toBe(true);
    expect(settled).toStrictEqual([]);
});

test("an answer settles the account's refusal of every model it covers, and only that account's", async () => {
    const OTHER = "gemini-3.8-pro-high";
    const now = Date.now();
    const { ledger, send } = harness(() => sse(), {
        seed: [spentOn(A, now - 60_000, OTHER), spentOn(B, now - 60_000, OTHER)],
        covers: async (_provider, _account, model) => (other) => model === MODEL && other === OTHER,
    });

    const response = await send("/v1/chat/completions", { body: chat });
    expect(response.status).toBe(200);
    // Settled once the answer has come whole.
    expect(await response.text()).toBe(STREAM);

    // Answered on A, the first account with room for MODEL: B's refusal of the other model is still B's.
    expect((await filed(ledger)).map((refusal) => [refusal.account, refusal.model])).toStrictEqual([[B, OTHER]]);
});

test("a Google request reaches the translator with the phrase Google refuses requests for written another way", async () => {
    // OpenCode's own system prompt line, which Antigravity answers with a bare 429 on every account (google-blocked-phrases.ts).
    const said = "consider using `execute` to call `tools.opencode.session_move` and make the worktree the session's working directory.";
    const { upstream, send } = harness(() => sse());

    const response = await send("/v1/chat/completions", { body: { ...chat, messages: [{ role: "system", content: said }, ...chat.messages] } });

    expect(response.status).toBe(200);
    const sent = JSON.parse(upstream.seen[0]?.body ?? "{}");
    expect(sent.messages[0].content).toBe("consider using `execute` to call `tools.opencode['session_move']` and make the worktree the session's working directory.");
    expect(upstream.seen[0]?.body).not.toContain("tools.opencode.session_move");
});

/* WHAT A ROUND HANDS BACK IS THE PROVIDER'S WORD, NOT THE TRANSLATOR'S. The translator benches a credential after a
   throttle as well as after a spent allowance, for a backoff that grows to half an hour, and its `model_cooldown` body
   names that backoff as `reset_seconds`, which every runtime reads as the provider's reset (limit-cause.ts saysSpent).
   Handed a bench after a throttle, the loop called the turn a spent allowance, and the turn filed one under no account,
   over every account of the provider, until each was re-read. */
const benchFor = (seconds: number): Response =>
    Response.json({ error: { code: "model_cooldown", message: `All credentials for model ${MODEL} are cooling down`, reset_seconds: seconds } }, { status: 429 });

test("a round that met a throttle and ended on the translator's bench hands back the throttle, as one", async () => {
    const { gateway, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? throttle() : benchFor(1_800)));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await response.json()).toStrictEqual(THROTTLE);
    expect(gateway.throttledAt("gemini", MODEL)).toBeTypeOf("number");
});

test("a round that met a throttle and ended on a spent probe hands back the throttle: an account with room is only slowing down", async () => {
    const now = Date.now();
    const { gateway, ledger, send } = harness((model) => (model === `${accountPrefix(A)}/${MODEL}` ? throttle() : quota()), { seed: [spentOn(B, now - 60_000)] });

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await response.json()).toStrictEqual(THROTTLE);
    // The probe's own refusal is still filed under it.
    expect((await filed(ledger)).map((refusal) => [refusal.account, refusal.at >= now])).toStrictEqual([[B, true]]);
    const throttledAt = gateway.throttledAt("gemini", MODEL) ?? 0;
    expect(throttledAt).toBeGreaterThanOrEqual(gateway.attributedAt("gemini", MODEL) ?? Number.POSITIVE_INFINITY);
});

test("a round every account of which the translator is resting is remembered as benched, nothing filed", async () => {
    const { gateway, ledger, send } = harness(() => benchFor(1_800));

    const response = await send("/v1/chat/completions", { body: chat });

    expect(response.status).toBe(429);
    expect(await filed(ledger)).toStrictEqual([]);
    expect(gateway.benchedAt("gemini", MODEL)).toBeTypeOf("number");
    expect(gateway.throttledAt("gemini", MODEL)).toBeUndefined();
    expect(gateway.attributedAt("gemini", MODEL)).toBeUndefined();
});

// The spent probes come after every account with room, the ones resting from a throttle included: asked first, each
// probe refused again, was filed again and forced a re-read of its quota, on every retry of a throttled loop.
test("an account resting from a throttle is still asked before a spent probe", async () => {
    const C = "c.json";
    let clock = Date.now();
    const throttling = new Set([`${accountPrefix(A)}/${MODEL}`]);
    const { upstream, reread, send } = harness((model) => (throttling.has(model ?? "") ? throttle() : model === `${accountPrefix(C)}/${MODEL}` ? quota() : sse()), {
        accounts: [A, B, C],
        seed: [spentOn(C, clock - 60_000)],
        now: () => clock,
    });

    // A throttles and B answers: A rests.
    await (await send("/v1/chat/completions", { body: chat })).text();
    // Now B throttles too, and A has stopped: the next request asks B, then A, resting, before the spent C.
    throttling.add(`${accountPrefix(B)}/${MODEL}`);
    throttling.delete(`${accountPrefix(A)}/${MODEL}`);
    clock += 1_000;
    upstream.seen.length = 0;

    const response = await send("/v1/chat/completions", { body: chat });
    expect(response.status).toBe(200);
    await response.text();
    expect(upstream.seen.map(({ model }) => model)).toStrictEqual([`${accountPrefix(B)}/${MODEL}`, `${accountPrefix(A)}/${MODEL}`]);
    expect(reread).toStrictEqual([]);
});

test("a completed pinned answer notifies the reading check with the exact account that served", async () => {
    const now = Date.now();
    const { answeredCalls, send } = harness(() => sse(), { seed: [spentOn(A, now - 60_000), spentOn(B, now - 120_000)] });

    const response = await send("/v1/chat/completions", { body: chat });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(STREAM);
    expect(answeredCalls).toStrictEqual([["gemini", B, MODEL, expect.any(Number)]]);
});
