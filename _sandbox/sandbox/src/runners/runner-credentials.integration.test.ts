import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import type { RunnerCredential } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import type { Services } from "../composition.js";
import { toRunnerCredential } from "../sandboxes/credential-lending.js";
import { createRunnerTranslatorProxyRoute } from "./runner-credentials.routes.js";
import { parentCredentialSource } from "./runner-credentials.js";
import type { RunnerIdentity } from "./runner-identity.js";

const TOKEN = "irt_test";
const quiet = { warn: () => undefined, info: () => undefined };

/* THE TRAVEL RULE, arm by arm: toRunnerCredential is every decision about what may leave the parent. */
describe("toRunnerCredential", () => {
    const TRANSLATOR = "http://127.0.0.1:8317";

    // A routed turn here is pointed at the daemon's translator gateway, which carries the same bearer and is loopback too.
    it.each(["the translator", "the translator's gateway"])("turns %s of the parent into a route, never a credential", (which) => {
        const baseUrl = which === "the translator" ? TRANSLATOR : "http://127.0.0.1:7777/translator-gateway/codex";
        const credentials = { endpoint: { baseUrl, authToken: "local-secret", model: "gpt-5", contextWindow: 262_144 } };
        expect(toRunnerCredential({ ok: true, credentials }, TRANSLATOR, "")).toEqual({ ok: true, kind: "parent-translator", model: "gpt-5", contextWindow: 262_144 });
    });

    it("passes a foreign endpoint through whole, bearer included — the runner dials it directly", () => {
        const endpoint = { baseUrl: "https://api.example.com", authToken: "sk-x", model: "m", contextWindow: 262_144 };
        expect(toRunnerCredential({ ok: true, credentials: { endpoint } }, TRANSLATOR, "")).toEqual({ ok: true, kind: "endpoint", ...endpoint });
    });

    it("forwards a stored account's access token with its account, so the refresh door can name it", () => {
        expect(toRunnerCredential({ ok: true, credentials: { oauthToken: "at-1", account: "a@b" } }, TRANSLATOR, "")).toEqual({
            ok: true,
            kind: "oauth",
            accessToken: "at-1",
            account: "a@b",
        });
    });

    it("the env fallback travels as an oauth value with no account, and with none the answer is a refusal, never a half-working turn", () => {
        expect(toRunnerCredential({ ok: true, credentials: {} }, TRANSLATOR, "env-oauth")).toEqual({ ok: true, kind: "oauth", accessToken: "env-oauth" });
        expect(toRunnerCredential({ ok: true, credentials: {} }, TRANSLATOR, "").ok).toBe(false);
    });
});

/* The runner side against a stub parent: what each answer kind becomes, and that a borrowed Claude token's successor is
   asked of the parent with the refused token named, then served from there on (privacy/gateway/current-credential.ts). */
describe("parentCredentialSource", () => {
    let server: ServerType;
    let identity: RunnerIdentity;
    let nextAnswer: RunnerCredential;
    const seen: { auth?: string | undefined; refreshBody?: unknown } = {};

    beforeAll(() => {
        const app = new Hono();
        app.post("/system/runners/credentials", (c) => {
            seen.auth = c.req.header("authorization");
            return c.json(nextAnswer);
        });
        app.post("/system/runners/credentials/refresh", async (c) => {
            seen.refreshBody = await c.req.json();
            return c.json({ accessToken: "at-2" });
        });
        server = serve({ fetch: app.fetch, port: 0 });
        const port = (server.address() as AddressInfo).port;
        identity = { parentUrl: `http://127.0.0.1:${port}`, id: "r", token: TOKEN, enrolledAt: 0 };
    });
    afterAll(() => {
        server.close();
    });

    it("an oauth answer carries the token and the account, lent until the parent's re-mint door answers its successor", async () => {
        nextAnswer = { ok: true, kind: "oauth", accessToken: "at-1", account: "a@b" };
        const source = parentCredentialSource(identity, quiet);
        const resolved = await source.resolve({ agent: "claude" });
        expect(seen.auth).toBe(`Bearer ${TOKEN}`);
        if (!resolved.ok) {
            throw new Error(resolved.message);
        }
        expect(resolved.credentials.oauthToken).toBe("at-1");
        expect(resolved.credentials.account).toBe("a@b");
        expect(source.claude?.lent("a@b")).toBe("at-1");
        expect(source.claude?.lent("someone-else")).toBeUndefined();
        expect(await source.claude?.remint("a@b", "at-1")).toBe("at-2");
        expect(seen.refreshBody).toEqual({ account: "a@b", rejected: "at-1" });
        expect(source.claude?.lent("a@b")).toBe("at-2");
    });

    it("a parent-translator answer becomes the proxy URL with the runner's OWN token as the bearer", async () => {
        // `trial` is what a parent older than the free trial's retirement (2026-12-21) may still send: read past, never kept.
        nextAnswer = { ok: true, kind: "parent-translator", model: "gpt-5", contextWindow: 262_144, trial: true };
        expect(await parentCredentialSource(identity, quiet).resolve({ agent: "codex" })).toEqual({
            ok: true,
            credentials: { endpoint: { baseUrl: `${identity.parentUrl}/system/runners/translator`, authToken: TOKEN, model: "gpt-5", contextWindow: 262_144 } },
        });
    });

    it("a refusal arrives as the same value a local resolution would produce", async () => {
        nextAnswer = { ok: false, code: "subscription-required", message: "connect it" };
        const resolved = await parentCredentialSource(identity, quiet).resolve({ agent: "grok" });
        expect(resolved).toEqual({ ok: false, code: "subscription-required", message: "connect it" });
    });

    it("an unreachable parent throws, which is the caller's cue to fall back to local accounts", async () => {
        const dead = { ...identity, parentUrl: "http://127.0.0.1:9" };
        await expect(parentCredentialSource(dead, quiet).resolve({})).rejects.toThrow();
    });
});

/* The translator proxy: the bearer swap is the whole security story — the runner's token in, the local one. */
describe("translator proxy", () => {
    let upstream: ServerType;
    let app: Hono;
    let upstreamSaw: { path?: string; body?: unknown; headers?: Headers };

    beforeAll(() => {
        upstreamSaw = {};
        const translator = new Hono();
        translator.post("/v1/messages", async (c) => {
            upstreamSaw = { path: c.req.path, body: await c.req.json(), headers: c.req.raw.headers };
            return c.json({ answered: true });
        });
        translator.post("/v1/hops", (c) =>
            c.body("{}", 200, {
                "content-type": "application/json",
                connection: "x-translator-hop",
                "x-translator-hop": "1",
                "keep-alive": "timeout=5",
                "x-kept": "yes",
            }),
        );
        upstream = serve({ fetch: translator.fetch, port: 0 });
        const translatorUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
        const services = {
            config: { translator: { url: translatorUrl, token: "local-secret" } },
            runners: { verify: async (presented: string) => (presented === TOKEN ? { kind: "enrolled", id: "r" } : { kind: "unknown" }) },
            logger: quiet,
        } as unknown as Services;
        app = new Hono();
        app.all("/system/runners/translator/*", createRunnerTranslatorProxyRoute(services));
    });
    afterAll(() => {
        upstream.close();
    });

    // In-process, so the runner's side can carry the hop-by-hop headers a real client's fetch would refuse to send.
    it("swaps the runner's bearer for the translator's and forwards path and body, but no hop-by-hop header nor any Connection names", async () => {
        const response = await app.request("/system/runners/translator/v1/messages", {
            method: "POST",
            headers: {
                authorization: `Bearer ${TOKEN}`,
                "content-type": "application/json",
                connection: "x-runner-hop",
                "x-runner-hop": "1",
                "proxy-authorization": "Basic cHJveHk6cGFzcw",
                te: "trailers",
                "x-kept": "yes",
            },
            body: JSON.stringify({ model: "gpt-5" }),
        });
        expect(await response.json()).toEqual({ answered: true });
        expect(upstreamSaw).toMatchObject({ path: "/v1/messages", body: { model: "gpt-5" } });
        for (const name of ["x-runner-hop", "proxy-authorization", "te"]) {
            expect(upstreamSaw.headers?.has(name)).toBe(false);
        }
        expect(upstreamSaw.headers?.get("x-kept")).toBe("yes");
        expect(upstreamSaw.headers?.get("authorization")).toBe("Bearer local-secret");
    });

    it("hands the runner the translator's answer without its hop-by-hop or framing headers", async () => {
        const response = await app.request("/system/runners/translator/v1/hops", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{}" });
        expect(response.status).toBe(200);
        for (const name of ["connection", "x-translator-hop", "keep-alive", "content-length"]) {
            expect(response.headers.has(name)).toBe(false);
        }
        expect(response.headers.get("x-kept")).toBe("yes");
        expect(await response.text()).toBe("{}");
    });

    it("no valid runner token, no door", async () => {
        const response = await app.request("/system/runners/translator/v1/messages", { method: "POST", headers: { authorization: "Bearer wrong" }, body: "{}" });
        expect(response.status).toBe(401);
    });
});
