import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { type AccountUsage, type TranslatorAccounts, TranslatorAccountsSchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    allowanceGroups,
    type FleetCapacity,
    fleetCapacity,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    PLAN_GROUP,
} from "@intentic/sandbox-contract/models/plan-pools";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type CliProxyClient, cliProxyManagementKey, createCliProxyClient, renderConfig, TRANSLATOR_BINARY_MISSING } from "../translator.js";

// In-memory account-usage store every client in this file shares; `accounts` reads it on every call.
const memoryStore = () => {
    const snapshots: Record<string, AccountUsage> = {};
    return {
        snapshots,
        store: {
            read: async () => snapshots,
            record: async (account: string, usage: AccountUsage) => {
                snapshots[account] = usage;
            },
            clear: async (account: string) => {
                delete snapshots[account];
            },
        },
    };
};

// Asserted on the rendered config, since the retry walk runs inside a separate binary that reads it; a missing key
// unmarshals to Go's zero, i.e. unbounded.
test("bounds how many accounts one request may be retried on", () => {
    const config = renderConfig({ port: 8789, authDir: "/agent-auth/cliproxy", apiKey: "api", managementKey: "management", compat: "" });

    expect(config).toContain("max-retry-credentials: 5");
});

// Filtered at the proxy's edge since the upstream paths don't all strip it themselves; asserted on the rendered config
// for the same reason as above. `prompt_cache_key` must survive: filtering it would cost the session's warm cache.
test("strips the cache-retention parameter nothing here sends, for every model the proxy serves", () => {
    const config = renderConfig({ port: 8789, authDir: "/agent-auth/cliproxy", apiKey: "api", managementKey: "management", compat: "" });

    expect(config).toContain(`payload:`);
    expect(config).toContain(`        - "prompt_cache_retention"`);
    expect(config).toContain(`        - name: "*"`);
    expect(config).not.toContain(`- "prompt_cache_key"`);
});

// CLIProxyAPI 8.1+ hashes the management key on each config save and refuses a save that leaves its plaintext anywhere
// else in the file, so a key shared with the request bearer fails every endpoint sync; it is also the key to every
// credential the proxy holds, which a harness handed the bearer must not have.
test("keeps the management key apart from the request bearer, and out of every other line", () => {
    const config = renderConfig({ port: 8789, authDir: "/agent-auth/cliproxy", apiKey: "api", managementKey: "management-only", compat: "" });

    expect(config).toContain(`api-keys:\n  - "api"`);
    expect(config.split("\n").filter((line) => line.includes("management-only"))).toEqual([`  secret-key: "management-only"`]);
    expect(cliProxyManagementKey()).toMatch(/^[\w-]{43}$/);
    expect(cliProxyManagementKey()).toBe(cliProxyManagementKey());
});

afterEach(() => unstubAllGlobals());

test("starts Kimi Code's headless device login through CLIProxyAPI", async () => {
    const fetchMock = jest.fn(async () =>
        Response.json({ url: "https://kimi.com/device?code=ABCD", user_code: "ABCD", state: "kmi-1", flow: "device" }),
    );
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.connect("kimi")).resolves.toEqual({
        url: "https://kimi.com/device?code=ABCD",
        code: "ABCD",
        state: "kmi-1",
        flow: "device",
    });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/kimi-auth-url", {
        headers: { authorization: "Bearer local" },
    });
});

// The whole list goes each time, since the daemon owns every entry; a rejection is answered, not thrown, with the
// proxy's own words, the only place its cause is named.
test("replaces the running proxy's endpoint list with the entries it is handed", async () => {
    const refusal = JSON.stringify({ error: "failed to save config: save would leave a plaintext remote management key" });
    const fetchMock = jest.fn(async () => new Response(refusal, { status: 500 }));
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });
    const compat = [{ name: "ollama", prefix: "ollama", "base-url": "http://127.0.0.1:11434/v1", headers: {}, "api-key-entries": [], models: [] }];
    const gemini = [{ "api-key": "k", prefix: "gemini-2", "base-url": "https://generativelanguage.googleapis.com", headers: {}, models: [] }];

    await expect(client.putEndpoints({ compat, gemini })).resolves.toEqual({ ok: false, status: 500, reason: refusal });
    const put = (body: unknown) => ({
        method: "PUT",
        headers: { authorization: "Bearer local", "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/openai-compatibility", put(compat));
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/gemini-api-key", put(gemini));
});

test("reads a managed device login's own status instead of inferring it from account count", async () => {
    const fetchMock = jest.fn(async () => Response.json({ status: "wait" }));
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.status("kimi", "kmi-1")).resolves.toEqual({ status: "wait" });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/get-auth-status?state=kmi-1", {
        headers: { authorization: "Bearer local" },
    });
});

test("marks the exact ChatGPT device login complete when its helper exits successfully", async () => {
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
        stdout,
        stderr: new PassThrough(),
        kill: jest.fn(),
    }) as unknown as ChildProcess;
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
        spawnFn: (() => child) as typeof import("node:child_process").spawn,
    });

    const connecting = client.connect("codex");
    stdout.write("Codex device URL: https://auth.openai.com/codex/device\nCodex device code: ABCD-EFGH\n");
    const flow = await connecting;

    expect(flow.state).toMatch(/^codex-/);
    await expect(client.status("codex", flow.state)).resolves.toEqual({ status: "wait" });
    child.emit("exit", 0, null);
    await expect(client.status("codex", flow.state)).resolves.toEqual({ status: "ok" });
});

test("starts Google's redirect login through CLIProxyAPI Antigravity auth URL", async () => {
    const fetchMock = jest.fn(async () =>
        Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=123", state: "state-123", status: "ok" }),
    );
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.connect("gemini")).resolves.toEqual({
        url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=123",
        code: "",
        state: "state-123",
        flow: "redirect",
    });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/antigravity-auth-url", {
        headers: { authorization: "Bearer local" },
    });
});

// Asked for only where someone of the owner's watches loopback: the proxy's own redirect login, whose attempt the proxy
// reports like Google's rather than a subprocess of this daemon's.
test("starts Codex's redirect login through the proxy when asked, and reads that attempt from the proxy", async () => {
    const fetchMock = jest.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/codex-auth-url")
            ? Response.json({
                  url: "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
                  state: "cdx-1",
              })
            : Response.json({ status: "wait" }),
    );
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.connect("codex", { redirect: true })).resolves.toEqual({
        url: "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
        code: "",
        state: "cdx-1",
        flow: "redirect",
    });
    await expect(client.status("codex", "cdx-1")).resolves.toEqual({ status: "wait" });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/get-auth-status?state=cdx-1", {
        headers: { authorization: "Bearer local" },
    });
});

// Builds a client whose proxy never answers, with or without the binary present; the two cases need different advice to
// the user.
const unreachableClient = (binaryPresent: boolean) => {
    stubGlobal("fetch", jest.fn().mockRejectedValue(new Error("fetch failed")));
    return createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
        binaryPresent: async () => binaryPresent,
    });
};

test("asks for a rebuild when Google connect finds no translator binary in this image", async () => {
    await expect(unreachableClient(false).connect("gemini")).rejects.toThrow(TRANSLATOR_BINARY_MISSING);
});

test("asks the user to wait when the translator is present but not answering yet", async () => {
    const failure = unreachableClient(true).connect("gemini");

    await expect(failure).rejects.toThrow(/starting up/);
    await expect(failure).rejects.not.toThrow(TRANSLATOR_BINARY_MISSING);
});

// The other half — accounts on disk when the proxy is unreachable — lives in translator.integration.test.ts, which
// needs a real auth dir.

test("completes Google's redirect login via oauth-callback", async () => {
    const fetchMock = jest.fn(async () => Response.json({ status: "ok" }));
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(
        client.complete({ provider: "gemini", redirectUrl: "http://localhost:51121/oauth-callback?code=abc&state=xyz", state: "xyz" }),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8789/v0/management/oauth-callback", {
        method: "POST",
        headers: { authorization: "Bearer local", "content-type": "application/json" },
        body: JSON.stringify({
            provider: "antigravity",
            redirect_url: "http://localhost:51121/oauth-callback?code=abc&state=xyz",
            state: "xyz",
        }),
    });
});

// CLIProxyAPI answers the callback OK for a Google account whose project discovery came back empty, files the
// credential without `project_id`, and keeps handing it turns that die at "antigravity auth missing project_id". The
// sign-in is only done when the credential it wrote can serve a turn.
test("refuses a Google sign-in whose credential landed with no Antigravity project", async () => {
    const calls: { url: string; method?: string; body?: Record<string, unknown> }[] = [];
    const fetchMock = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        calls.push({ url, ...(init?.method === undefined ? {} : { method: init.method }), ...(body === undefined ? {} : { body }) });
        return url.endsWith("/auth-files")
            ? Response.json({ files: [{ name: "google-a.json", provider: "antigravity", email: "fresh@example.com" }] })
            : Response.json({ status: "ok" });
    });
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    const failure = client.complete({ provider: "gemini", redirectUrl: "http://localhost:51121/oauth-callback?code=abc", state: "xyz" });

    // Names the account and the one thing that fixes it, since only Google can hand that account a project.
    await expect(failure).rejects.toThrow(/fresh@example\.com.*no Antigravity project/s);
    await expect(failure).rejects.toThrow("antigravity.google.com");
    // Benched in the proxy, which reads such a credential as healthy and would otherwise keep routing turns to it.
    expect(calls.find((call) => call.url.endsWith("/auth-files/status"))).toEqual({
        url: "http://127.0.0.1:8789/v0/management/auth-files/status",
        method: "PATCH",
        body: { name: "google-a.json", disabled: true },
    });
});

// A fleet collects these: one account is signed in, benched for having no project, and left on the roster to be fixed.
// Judging every project-less file again on the next sign-in reported that old account as the failure, and told the user
// to go and fix an address they had not touched.
test("names the account this sign-in wrote, not one benched for the same thing long ago", async () => {
    const calls: { url: string; body?: Record<string, unknown> }[] = [];
    const fetchMock = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        calls.push({ url, ...(body === undefined ? {} : { body }) });
        return url.endsWith("/auth-files")
            ? Response.json({
                  files: [
                      // Signed in weeks ago, judged then, and out of the rotation ever since.
                      { name: "old.json", provider: "antigravity", email: "old@example.com", disabled: true },
                      { name: "new.json", provider: "antigravity", email: "new@example.com" },
                  ],
              })
            : Response.json({ status: "ok" });
    });
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    const failure = client.complete({ provider: "gemini", redirectUrl: "http://localhost:51121/oauth-callback?code=abc", state: "xyz" });

    await expect(failure).rejects.toThrow(/new@example\.com/);
    await expect(failure).rejects.not.toThrow(/old@example\.com/);
    // And benches only it: the other is already out, and a second PATCH would say nothing new.
    expect(calls.filter((call) => call.url.endsWith("/auth-files/status")).map((call) => call.body)).toEqual([{ name: "new.json", disabled: true }]);
});

test("reads Kimi's provider-scoped model definitions without owned_by inference", async () => {
    stubGlobal(
        "fetch",
        jest.fn(async () =>
            Response.json({
                channel: "kimi",
                models: [
                    {
                        id: "kimi-k3",
                        display_name: "Kimi K3",
                        description: "Flagship",
                        owned_by: "moonshot",
                        thinking: { levels: ["low", "high", "max"] },
                    },
                ],
            }),
        ),
    );
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.models("kimi")).resolves.toEqual([
        { id: "kimi-k3", label: "Kimi K3", description: "Flagship", efforts: ["low", "high", "max"] },
    ]);
});

test("projects CLIProxyAPI's Kimi auth files as connected subscription accounts", async () => {
    stubGlobal(
        "fetch",
        jest.fn(async () => Response.json({ files: [{ name: "kimi-user.json", provider: "kimi", label: "Kimi User" }] })),
    );
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await expect(client.accounts()).resolves.toEqual({
        codex: [],
        grok: [],
        kimi: [{ name: "kimi-user.json", label: "Kimi User" }],
        gemini: [],
    });
});

// Pins two things about the routed accounts' quota path: rows carry `usage`, and reading them from `accounts` never
// triggers an upstream round-trip.
describe("translator subscription usage", () => {
    const cliProxyFetch = (calls: { url: string; body?: Record<string, unknown> }[]) =>
        (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const url = String(input);
            const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
            calls.push({ url, ...(body === undefined ? {} : { body }) });
            if (url.endsWith("/auth-files")) {
                return Response.json({
                    files: [
                        {
                            name: "codex-a.json",
                            provider: "codex",
                            email: "chat@example.com",
                            auth_index: "codex-index",
                            id_token: { chatgpt_account_id: "chatgpt-account" },
                        },
                        {
                            name: "google-a.json",
                            provider: "antigravity",
                            email: "google@example.com",
                            auth_index: "google-index",
                            project_id: "google-project",
                        },
                        { name: "grok-a.json", provider: "xai", email: "grok@example.com", auth_index: "grok-index" },
                        // Benched by the proxy itself, in the shape /auth-files lists it.
                        {
                            name: "kimi-a.json",
                            provider: "kimi",
                            email: "kimi@example.com",
                            auth_index: "kimi-index",
                            unavailable: true,
                            status_message: "quota exceeded",
                            next_retry_after: "2027-01-15T08:10:00Z",
                        },
                    ],
                });
            }
            if (body?.[`url`] === "https://chatgpt.com/backend-api/wham/usage") {
                return Response.json({
                    status_code: 200,
                    body: JSON.stringify({ rate_limit: { primary_window: { used_percent: 41, limit_window_seconds: 18_000 } } }),
                });
            }
            if (String(body?.[`url`]).startsWith("https://cli-chat-proxy.grok.com/")) {
                const currentPeriod = { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-12-20T00:00:00Z", end: "2026-12-27T00:00:00Z" };
                return Response.json({
                    status_code: 200,
                    body: JSON.stringify({ config: { creditUsagePercent: 64, currentPeriod, prepaidBalance: { val: 500 } } }),
                });
            }
            return Response.json({
                status_code: 200,
                body: JSON.stringify({
                    groups: [{ displayName: "Google", buckets: [{ bucketId: "weekly", remainingFraction: 0.3 }] }],
                }),
            });
        }) as typeof fetch;

    test("records every readable account's quota and serves it on the rows without exposing its token", async () => {
        const calls: { url: string; body?: Record<string, unknown> }[] = [];
        const { store, snapshots } = memoryStore();
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: store,
            fetchFn: cliProxyFetch(calls),
        });

        // Targets are read directly here, as the headroom service would read them.
        const targets = await client.headroom.targets();
        const credited: string[] = [];
        for (const target of targets) {
            const reading = await target.read();
            if (reading.paidCredits === true) {
                credited.push(target.key);
            }
            // Mirrors the service: no pool read leaves nothing recorded.
            if (reading.groups.length > 0) {
                await store.record(target.key, { groups: [...reading.groups], measuredAt: Date.now() });
            }
        }
        const accounts = await client.accounts();

        expect(() => TranslatorAccountsSchema.parse(accounts)).not.toThrow();
        // Benched, not excluded: Kimi is still a target since the bench is the proxy's, not the plan's.
        expect(targets.map((target) => [target.provider, target.key])).toEqual([
            ["codex", "codex:codex-a.json"],
            ["grok", "grok:grok-a.json"],
            ["kimi", "kimi:kimi-a.json"],
            ["gemini", "gemini:google-a.json"],
        ]);
        expect(accounts.codex[0]).toMatchObject({
            name: "codex-a.json",
            label: "chat@example.com",
            usage: { groups: [{ id: "plan", gates: "all", windows: [expect.objectContaining({ id: "plan:5h", utilization: 41, gates: "all" })] }] },
        });
        expect(accounts.gemini[0]).toMatchObject({
            name: "google-a.json",
            label: "google@example.com",
            // A group naming neither family is the plan's own allowance and gates everything.
            usage: { groups: [expect.objectContaining({ gates: "all", windows: [expect.objectContaining({ utilization: 70, gates: "all" })] })] },
        });
        // Namespaced by provider: shared with native accounts; a file name is unique only per provider.
        expect(Object.keys(snapshots).toSorted()).toEqual(["codex:codex-a.json", "gemini:google-a.json", "grok:grok-a.json"]);
        // What the reader said of paid credits reaches the sweep, which files it.
        expect(credited).toEqual(["grok:grok-a.json"]);

        const proxied = calls.filter((call) => call.url.endsWith("/api-call")).map((call) => call.body!);
        expect(proxied.find((call) => call[`auth_index`] === "codex-index")?.[`header`]).toMatchObject({
            Authorization: "Bearer $TOKEN$",
            "Chatgpt-Account-Id": "chatgpt-account",
        });
        expect(proxied.find((call) => call[`auth_index`] === "google-index")).toMatchObject({
            data: JSON.stringify({ project: "google-project" }),
        });
        // The proxy substitutes the token server-side; ours must never appear in the request.
        expect(JSON.stringify(proxied)).not.toContain("management-secret");
        expect(proxied.find((call) => call[`auth_index`] === "grok-index")?.[`header`]).toMatchObject({ Authorization: "Bearer $TOKEN$" });
        expect(accounts.grok[0]).toMatchObject({
            name: "grok-a.json",
            usage: { groups: [{ id: "plan", windows: [{ id: "plan:7d", utilization: 64 }] }] },
        });
    });

    // An idle sandbox whose proxy is not running sent it a listing every quarter hour, for nothing.
    test("a proxy known to be down is not asked: the subscriptions come off the auth dir, and no quota is read", async () => {
        const calls: { url: string; body?: Record<string, unknown> }[] = [];
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            fetchFn: cliProxyFetch(calls),
            running: () => false,
        });

        expect(await client.headroom.targets()).toEqual([]);
        expect(await client.accounts()).toEqual({ codex: [], grok: [], kimi: [], gemini: [] });
        expect(calls).toEqual([]);
    });

    // `accounts` never awaits upstream; the headroom service populates the store on its own triggers instead.
    test("answers from the store rather than awaiting upstream, and carries the proxy's own bench of a credential", async () => {
        const calls: { url: string; body?: Record<string, unknown> }[] = [];
        const { store } = memoryStore();
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: store,
            fetchFn: cliProxyFetch(calls),
        });

        // Store starts cold: rows return unmeasured, nothing asked upstream yet.
        const first = await client.accounts();
        expect(first.codex[0]).not.toHaveProperty("usage");
        expect(calls.filter((call) => call.url.endsWith("/api-call"))).toHaveLength(0);
        // A benched file's row reports the proxy's retry instant, overriding whatever the last reading said.
        expect(first.kimi[0]).toMatchObject({ name: "kimi-a.json", cooling: { until: 1_800_000_600, reason: "quota exceeded" } });
        expect(first.gemini[0]).not.toHaveProperty("cooling");
        await expect(capacityOf(client, "kimi", "kimi-k2")).resolves.toEqual({
            kind: "spent",
            accounts: 1,
            reopensAt: 1_800_000_600,
            pool: undefined,
        });
        // A file the provider holds alone is what a pushed reading can be filed under; a fleet is not.
        await expect(client.sharedUsageKey("codex")).resolves.toBe("codex:codex-a.json");
    });

    // Whether a spent provider can still serve a model, and when it reopens: CLIProxyAPI's own 429 names no account and
    // no per-account reset. Pins the correction: the pool the turn's model actually spends.
    // The groups Google's readers build (google/model-pools.ts), recorded here by hand.
    const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
    const GEMINI: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } };
    const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };

    // Google rows carry a project: a Google credential without one serves no turn at all, which is a different test.
    const filesNamed = (provider: string, names: readonly string[]) =>
        (async (input: string | URL): Promise<Response> =>
            String(input).endsWith("/auth-files")
                ? Response.json({
                      files: names.map((name) => ({
                          name,
                          provider,
                          auth_index: name,
                          ...(provider === "antigravity" ? { project_id: "google-project" } : {}),
                      })),
                  })
                : Response.json({ status_code: 500 })) as typeof fetch;

    // The readings' clock: a minute before the real one capacityOf judges at (Date.now()), so a reading taken at T is still
    // current, and a reset TS + n seconds (TS is T in epoch seconds, as a window's resetsAt is) is still ahead.
    const T = Date.now() - 60_000;
    const TS = Math.floor(T / 1000);

    // What a provider's credentials, as the translator lists them, can serve of a model by the one rule (fleetCapacity).
    const capacityOf = async (client: CliProxyClient, provider: keyof TranslatorAccounts, model: string): Promise<FleetCapacity> =>
        fleetCapacity(
            (await client.accounts())[provider].map((row) => ({ account: row.name, label: row.label, usage: row.usage, cooling: row.cooling })),
            [],
            { id: model },
            Date.now(),
        );

    const clientOver = (store: ReturnType<typeof memoryStore>["store"], provider: string, names: readonly string[]) =>
        createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: store,
            fetchFn: filesNamed(provider, names),
        });

    test("reports the earliest reset among a provider's exhausted accounts", async () => {
        const { store } = memoryStore();
        const windows = {
            "spent-late.json": { utilization: 100, resetsAt: TS + 3_000 },
            "spent-early.json": { utilization: 100, resetsAt: TS + 2_000 },
        };
        for (const [name, window] of Object.entries(windows)) {
            await store.record(`gemini:${name}`, {
                groups: allowanceGroups([{ group: THIRD_PARTY, label: THIRD_PARTY.label, periodSeconds: 604_800, ...window }]),
                measuredAt: T,
            });
        }
        const client = clientOver(store, "antigravity", Object.keys(windows));

        await expect(capacityOf(client, "gemini", "claude-opus-4-6-thinking")).resolves.toEqual({
            kind: "spent",
            accounts: 2,
            reopensAt: TS + 2_000,
            pool: "Claude and GPT models",
        });
        // Another provider's accounts are not this provider's headroom, however spent they are.
        await expect(capacityOf(client, "codex", "gpt-5")).resolves.toEqual({ kind: "unknown" });
    });

    // One Google sign-in meters Gemini separately from Claude/GPT models, on separate clocks; a turn reads the pool its
    // own model spends.
    test("answers from the pool the turn's model spends, not from the account's fullest one", async () => {
        const { store } = memoryStore();
        await store.record("gemini:spent-for-gemini.json", {
            groups: allowanceGroups([
                { group: GEMINI, label: GEMINI.label, periodSeconds: 604_800, utilization: 100, resetsAt: TS + 2_000 },
                { group: THIRD_PARTY, label: THIRD_PARTY.label, periodSeconds: 604_800, utilization: 73, resetsAt: TS + 9_000 },
            ]),
            measuredAt: T,
        });
        const client = clientOver(store, "antigravity", ["spent-for-gemini.json"]);

        await expect(capacityOf(client, "gemini", "gemini-3-pro")).resolves.toEqual({
            kind: "spent",
            accounts: 1,
            reopensAt: TS + 2_000,
            pool: "Gemini models",
        });
        // Nothing is out, so there is no pool to name; the reading with room says when it was taken.
        await expect(capacityOf(client, "gemini", "claude-opus-4-6-thinking")).resolves.toEqual({
            kind: "serving",
            serving: 1,
            accounts: 1,
            roomMeasuredAt: T,
        });
    });

    // The translator balances across every account, so one with room can still serve the turn among many spent ones.
    test("reports headroom rather than a reset while any account can still serve the pool", async () => {
        const { store } = memoryStore();
        for (const name of ["spent-1.json", "spent-2.json"]) {
            await store.record(`gemini:${name}`, {
                groups: allowanceGroups([
                    { group: THIRD_PARTY, label: THIRD_PARTY.label, periodSeconds: 604_800, utilization: 100, resetsAt: TS + 2_000 },
                ]),
                measuredAt: T,
            });
        }
        await store.record("gemini:has-room.json", {
            groups: allowanceGroups([
                { group: THIRD_PARTY, label: THIRD_PARTY.label, periodSeconds: 604_800, utilization: 73, resetsAt: TS + 9_000 },
            ]),
            measuredAt: T,
        });
        const client = clientOver(store, "antigravity", ["spent-1.json", "spent-2.json", "has-room.json"]);

        await expect(capacityOf(client, "gemini", "claude-opus-4-6-thinking")).resolves.toEqual({
            kind: "serving",
            serving: 1,
            accounts: 3,
            roomMeasuredAt: T,
        });
    });

    // An unmeasured or renamed bucket is no reading of this pool, never another pool's: such an account may still answer.
    test("keeps a model servable on accounts with no reading for its pool", async () => {
        const { store } = memoryStore();
        await store.record("gemini:unread.json", {
            groups: allowanceGroups([{ group: GEMINI, label: GEMINI.label, periodSeconds: 604_800, utilization: 100, resetsAt: TS + 1_000 }]),
            measuredAt: T,
        });
        const client = clientOver(store, "antigravity", ["unread.json", "never-polled.json"]);

        await expect(capacityOf(client, "gemini", "claude-opus-4-6-thinking")).resolves.toEqual({
            kind: "serving",
            serving: 2,
            accounts: 2,
            roomMeasuredAt: undefined,
        });
    });

    test("treats an undivided plan's every window as gating, with no pool to name", async () => {
        const { store } = memoryStore();
        await store.record("codex:one.json", {
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 18_000, utilization: 100, resetsAt: TS + 1_000 },
                { group: PLAN, periodSeconds: 604_800, utilization: 12, resetsAt: TS + 8_000 },
            ]),
            measuredAt: T,
        });
        const client = clientOver(store, "codex", ["one.json"]);

        await expect(capacityOf(client, "codex", "gpt-5")).resolves.toEqual({ kind: "spent", accounts: 1, reopensAt: TS + 1_000, pool: undefined });
    });

    // Runs at boot for the sandboxes that collected one before the sign-in guard existed: without it the user keeps
    // losing one turn in every rotation and nothing says which account is eating them.
    test("takes an already-stored Google credential with no project out of the proxy's rotation", async () => {
        const calls: { url: string; method?: string; body?: Record<string, unknown> }[] = [];
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            fetchFn: (async (input: string | URL, init?: RequestInit): Promise<Response> => {
                const url = String(input);
                const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
                calls.push({ url, ...(init?.method === undefined ? {} : { method: init.method }), ...(body === undefined ? {} : { body }) });
                return url.endsWith("/auth-files")
                    ? Response.json({
                          files: [
                              { name: "onboarded.json", provider: "antigravity", project_id: "google-project" },
                              { name: "no-project.json", provider: "antigravity" },
                              // Benched already: re-benching it would be a second call for no change.
                              { name: "known-bad.json", provider: "antigravity", disabled: true },
                              // Only Google's channel is billed to a project; no other provider is judged on one.
                              { name: "kimi-a.json", provider: "kimi" },
                          ],
                      })
                    : Response.json({ status: "ok" });
            }) as typeof fetch,
        });

        await expect(client.benchUnusable()).resolves.toEqual(["no-project.json"]);
        expect(calls.filter((call) => call.url.endsWith("/auth-files/status")).map((call) => call.body)).toEqual([
            { name: "no-project.json", disabled: true },
        ]);
    });

    // A credential the proxy kept in its rotation keeps catching turns, so a refused bench is a failure, never a name.
    test("reports a bench the proxy refused as a failure rather than as a credential taken out", async () => {
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            fetchFn: (async (input: string | URL): Promise<Response> =>
                String(input).endsWith("/auth-files")
                    ? Response.json({ files: [{ name: "no-project.json", provider: "antigravity" }] })
                    : new Response("", { status: 404 })) as typeof fetch,
        });

        await expect(client.benchUnusable()).rejects.toThrow("The translator refused to bench no-project.json (404).");
    });

    // The proxy lists such a file as active and never benches it itself, so the row and the fleet tally have to.
    test("counts a Google account with no project as serving nothing, however healthy the proxy calls it", async () => {
        const { store } = memoryStore();
        await store.record("gemini:no-project.json", {
            groups: allowanceGroups([{ group: THIRD_PARTY, label: THIRD_PARTY.label, periodSeconds: 604_800, utilization: 4, resetsAt: 9_000 }]),
            measuredAt: 0,
        });
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: store,
            fetchFn: (async (input: string | URL): Promise<Response> =>
                String(input).endsWith("/auth-files")
                    ? Response.json({
                          files: [
                              { name: "no-project.json", provider: "antigravity", email: "fresh@example.com", auth_index: "i", status: "active" },
                          ],
                      })
                    : Response.json({ status_code: 500 })) as typeof fetch,
        });

        const accounts = await client.accounts();

        expect(() => TranslatorAccountsSchema.parse(accounts)).not.toThrow();
        expect(accounts.gemini[0]).toMatchObject({ name: "no-project.json", cooling: { reason: "no Antigravity project on this Google account" } });
        // No reopen instant: nothing about waiting gives that account a project.
        expect(accounts.gemini[0]?.cooling).not.toHaveProperty("until");
        // Spent despite the reading with room, so the fleet's headroom never counts an account that cannot answer.
        await expect(capacityOf(client, "gemini", "claude-opus-4-6-thinking")).resolves.toEqual({
            kind: "spent",
            accounts: 1,
            reopensAt: undefined,
            pool: undefined,
        });
    });

    test("asks the proxy to drop the account it is told to disconnect", async () => {
        const calls: { url: string; body?: Record<string, unknown> }[] = [];
        const { store } = memoryStore();
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: store,
            fetchFn: cliProxyFetch(calls),
        });

        await client.disconnect("gemini", "google-a.json");
        expect(calls.some((call) => call.url.endsWith("/auth-files?name=google-a.json"))).toBe(true);
    });
});

// The proxy benches a spent credential until the reset the provider quoted and never asks upstream before then, so a
// limit reset early (spent from the provider's own page) left every turn refused locally with `model_cooldown` for days.
describe("a bench the provider's later reading contradicts", () => {
    const BENCHED_AT = "2026-09-30T11:15:03Z";
    const benchedCodex = (extra: Record<string, unknown>) => ({
        name: "codex-team.json",
        provider: "codex",
        email: "team@example.com",
        auth_index: "team-index",
        unavailable: true,
        status: "error",
        status_message: "usage limit reached",
        next_retry_after: "2026-10-03T10:38:27Z",
        updated_at: BENCHED_AT,
        ...extra,
    });

    const proxyWith = (file: Record<string, unknown>, weeklyUsed: number, calls: { url: string; body?: unknown }[]) =>
        (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const url = String(input);
            calls.push({ url, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}) });
            if (url.endsWith("/auth-files")) {
                return Response.json({ files: [file] });
            }
            if (url.endsWith("/reset-quota")) {
                return Response.json({ status: "ok" });
            }
            return Response.json({
                status_code: 200,
                body: JSON.stringify({
                    rate_limit: {
                        primary_window: { used_percent: 0, limit_window_seconds: 18_000 },
                        secondary_window: { used_percent: weeklyUsed, limit_window_seconds: 604_800 },
                    },
                }),
            });
        }) as typeof fetch;

    const readAll = async (file: Record<string, unknown>, weeklyUsed: number): Promise<{ url: string; body?: unknown }[]> => {
        const calls: { url: string; body?: unknown }[] = [];
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            fetchFn: proxyWith(file, weeklyUsed, calls),
        });
        for (const target of await client.headroom.targets()) {
            await target.read();
        }
        return calls.filter((call) => call.url.endsWith("/reset-quota"));
    };

    test("lifts the proxy's bench once a reading taken after it shows room in every pool", async () => {
        const lifts = await readAll(benchedCodex({}), 0);

        expect(lifts).toEqual([{ url: "http://cliproxy.test/reset-quota", body: { auth_index: "team-index" } }]);
    });

    test("leaves the bench while the reading still shows a spent pool", async () => {
        expect(await readAll(benchedCodex({}), 100)).toEqual([]);
    });

    test("leaves an operator's switch, and a bench the listing does not date", async () => {
        expect(await readAll(benchedCodex({ disabled: true }), 0)).toEqual([]);
        expect(await readAll(benchedCodex({ updated_at: undefined }), 0)).toEqual([]);
    });

    test("leaves a bench set after the reading was taken", async () => {
        expect(await readAll(benchedCodex({ updated_at: "2999-01-01T00:00:00Z" }), 0)).toEqual([]);
    });

    test("asks nothing of a credential the proxy is not benching", async () => {
        expect(await readAll(benchedCodex({ unavailable: false, next_retry_after: undefined }), 0)).toEqual([]);
    });
});

// Google's ask that an account's owner verify it, kept past the proxy's own bench (translator-verification.ts) and lifted
// only by Google's own word that the account is clear (google/account-verification.ts).
describe("an account Google wants its owner to verify", () => {
    const BENCHED_AT = "2026-09-30T11:15:03Z";
    const PAGE = "https://accounts.google.com/v3/signin/continue?plt=first";
    const FRESH_PAGE = "https://accounts.google.com/v3/signin/continue?plt=second";
    const refusal = (page: string) => ({
        error: {
            code: 403,
            message: "Verify your account to continue.",
            status: "PERMISSION_DENIED",
            details: [{ reason: "VALIDATION_REQUIRED", metadata: { validation_url: page } }],
        },
    });
    const googleFile = (extra: Record<string, unknown> = {}) => ({
        name: "google-verify.json",
        provider: "antigravity",
        email: "owner@example.com",
        auth_index: "google-verify-index",
        project_id: "google-project",
        status: "active",
        updated_at: BENCHED_AT,
        ...extra,
    });
    // The proxy resting the credential on the refusal that asked.
    const benchedFile = () => googleFile({ unavailable: true, status: "error", status_message: JSON.stringify(refusal(PAGE)) });
    // Google's `loadCodeAssist` answer: waiting on the owner at `page`, or clear.
    const load = (page: string | undefined) =>
        page === undefined
            ? { currentTier: { id: "free-tier" }, allowedTiers: [{ id: "free-tier" }] }
            : { ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", tierId: "free-tier", validationUrl: page }] };

    // A stand-in proxy whose listing and Google answers a test changes between steps.
    const world = (initial: { file: Record<string, unknown>; load: object | undefined }) => {
        const state = { ...initial };
        const calls: { url: string; body?: unknown }[] = [];
        // SAFETY: this fake answers every fetch call the client makes; Bun's extra preconnect helper is never called.
        const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const url = String(input);
            const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
            calls.push(body === undefined ? { url } : { url, body });
            if (url.endsWith("/auth-files")) {
                return Response.json({ files: [state.file] });
            }
            if (url.endsWith("/reset-quota")) {
                return Response.json({ status: "ok" });
            }
            // SAFETY: every body this client posts is a JSON object; `api-call`'s names the upstream URL it asks.
            const upstream = (body as { url?: string } | undefined)?.url ?? "";
            if (upstream.endsWith(":loadCodeAssist")) {
                return state.load === undefined
                    ? Response.json({ status_code: 503, body: "{}" })
                    : Response.json({ status_code: 200, body: JSON.stringify(state.load) });
            }
            // Every quota pool full, as Google answers it for an account it refuses every turn.
            return Response.json({
                status_code: 200,
                body: JSON.stringify({ groups: [{ displayName: "Google", buckets: [{ bucketId: "weekly", remainingFraction: 1 }] }] }),
            });
        }) as typeof fetch;
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            fetchFn,
        });
        const readAll = async (): Promise<void> => {
            for (const target of await client.headroom.targets()) {
                await target.read();
            }
        };
        const row = async () => (await client.accounts()).gemini[0];
        const lifts = () => calls.filter((call) => call.url.endsWith("/reset-quota"));
        return { state, client, readAll, row, lifts };
    };

    test("keeps the Verify link on the row once the proxy's bench lapses, and out of every placement", async () => {
        const google = world({ file: benchedFile(), load: undefined });
        expect((await google.row())?.cooling).toEqual({ reason: "Verify your account to continue.", verify: PAGE });

        // The proxy's retry clock ran out, or it restarted: it serves the credential as if nothing had been asked.
        google.state.file = googleFile();

        expect((await google.row())?.cooling).toEqual({ reason: "Verify your account to continue.", verify: PAGE });
    });

    test("a full quota answer lifts nothing: Google answers it for an account it refuses every turn", async () => {
        const google = world({ file: benchedFile(), load: load(FRESH_PAGE) });

        await google.readAll();

        expect(google.lifts()).toEqual([]);
        // The newest page Google named is the one the row offers.
        expect((await google.row())?.cooling?.verify).toBe(FRESH_PAGE);
    });

    test("a check that could not be made leaves the ask standing", async () => {
        const google = world({ file: benchedFile(), load: undefined });

        await google.readAll();

        expect(google.lifts()).toEqual([]);
        expect((await google.row())?.cooling?.verify).toBe(PAGE);
    });

    test("Google's word that the account is clear drops the ask and lifts the proxy's bench", async () => {
        const google = world({ file: benchedFile(), load: load(PAGE) });
        await google.readAll();
        expect(google.lifts()).toEqual([]);

        google.state.load = load(undefined);
        await google.readAll();

        expect(google.lifts()).toEqual([{ url: "http://cliproxy.test/reset-quota", body: { auth_index: "google-verify-index" } }]);
        google.state.file = googleFile();
        expect((await google.row())?.cooling).toBeUndefined();
    });

    test("an account Google flags between turns gets its Verify link at its next read, before any turn is sent there", async () => {
        const google = world({ file: googleFile(), load: load(PAGE) });
        expect((await google.row())?.cooling).toBeUndefined();

        await google.readAll();

        expect((await google.row())?.cooling).toEqual({ reason: "Verify your account to continue.", verify: PAGE });
    });

    test("a refusal the gateway was handed keeps the ask; one naming no page is no such refusal", async () => {
        const google = world({ file: googleFile(), load: undefined });

        expect(await google.client.verificationWanted("google-verify.json", JSON.stringify({ error: { code: 403, message: "Forbidden" } }))).toBe(
            false,
        );
        expect((await google.row())?.cooling).toBeUndefined();
        expect(await google.client.verificationWanted("google-verify.json", JSON.stringify(refusal(PAGE)))).toBe(true);

        expect((await google.row())?.cooling).toEqual({ reason: "Verify your account to continue.", verify: PAGE });
    });

    test("an operator's switch stays the operator's, whatever is asked", async () => {
        const google = world({ file: googleFile({ disabled: true }), load: undefined });
        await google.client.verificationWanted("google-verify.json", JSON.stringify(refusal(PAGE)));

        expect((await google.row())?.cooling).toEqual({ reason: "disabled in the translator" });
    });

    test("accounts waiting on their owner are read first in a sweep", async () => {
        const google = world({ file: googleFile(), load: undefined });
        const other = googleFile({ name: "a-first.json", auth_index: "other-index" });
        const files = [other, google.state.file];
        const client = createCliProxyClient({
            managementUrl: "http://cliproxy.test",
            managementKey: "management-secret",
            configPath: "/tmp/config",
            authDir: "/tmp/does-not-exist-authdir",
            usageStore: memoryStore().store,
            // SAFETY: the listing is the only thing this client reads in this test; Bun's preconnect helper is never called.
            fetchFn: (async (_input: string | URL | Request, _init?: RequestInit): Promise<Response> => Response.json({ files })) as typeof fetch,
        });
        expect((await client.headroom.targets()).map((target) => target.key)).toEqual(["gemini:a-first.json", "gemini:google-verify.json"]);

        await client.verificationWanted("google-verify.json", JSON.stringify(refusal(PAGE)));

        expect((await client.headroom.targets()).map((target) => target.key)).toEqual(["gemini:google-verify.json", "gemini:a-first.json"]);
    });
});

// The proxy's /v1/models drops a model while its only credential is benched; the plan's coverage is read per
// credential instead, so a team-only model survives a spent team seat.
test("answers what every enabled credential of a provider is registered for, benched or not", async () => {
    const registered: Record<string, string[]> = {
        "codex-team.json": ["gpt-6.1-sol", "gpt-6-astra", "gpt-5.5"],
        "codex-free.json": ["gpt-6-luna", "gpt-5.5"],
        "codex-off.json": ["gpt-retired"],
        "kimi-1.json": ["kimi-k3"],
    };
    const fetchMock = jest.fn(async (url: string) => {
        if (url.endsWith("/auth-files")) {
            return Response.json({
                files: [
                    { name: "codex-team.json", provider: "codex", unavailable: true, status: "error" },
                    { name: "codex-free.json", provider: "codex" },
                    { name: "codex-off.json", provider: "codex", disabled: true },
                    { name: "kimi-1.json", provider: "kimi" },
                ],
            });
        }
        const name = decodeURIComponent(new URL(url).searchParams.get("name") ?? "");
        return Response.json({ models: (registered[name] ?? []).map((id) => ({ id })) });
    });
    stubGlobal("fetch", fetchMock);
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    expect((await client.planModels("codex")).toSorted()).toEqual(["gpt-5.5", "gpt-6-astra", "gpt-6-luna", "gpt-6.1-sol"]);
});

// 2026-11-20: ChatGPT refused GPT-6.1-Terra on a Free sign-in the translator listed it for; the gateway reports it.
test("a model the provider refused on a credential leaves its row and the plan, and is withdrawn once no credential lists it", async () => {
    const registered = new Map([
        ["codex-team.json", ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]],
        ["codex-free.json", ["gpt-6.1-terra", "gpt-6-luna"]],
    ]);
    let files = [
        { name: "codex-team.json", provider: "codex" },
        { name: "codex-free.json", provider: "codex" },
    ];
    stubGlobal(
        "fetch",
        jest.fn(async (url: string) => {
            if (url.endsWith("/auth-files")) {
                return Response.json({ files });
            }
            const name = decodeURIComponent(new URL(url).searchParams.get("name") ?? "");
            return Response.json({ models: (registered.get(name) ?? []).map((id) => ({ id })) });
        }),
    );
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    await client.refuseModel("codex-free.json", "gpt-6.1-terra");

    expect((await client.accounts()).codex.find((row) => row.name === "codex-free.json")?.models).toEqual(["gpt-6-luna"]);
    // The Team sign-in still runs it: on the plan, and not withdrawn.
    expect((await client.planModels("codex")).toSorted()).toEqual(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    expect(await client.refusedModels("codex")).toEqual([]);
    // With the Team sign-in gone, nothing here runs it.
    files = [{ name: "codex-free.json", provider: "codex" }];
    expect(await client.refusedModels("codex")).toEqual(["gpt-6.1-terra"]);
});

test("answers no plan models when the proxy cannot say, rather than throwing", async () => {
    stubGlobal(
        "fetch",
        jest.fn(async (url: string) =>
            url.endsWith("/auth-files")
                ? Response.json({ files: [{ name: "codex-team.json", provider: "codex" }] })
                : new Response("", { status: 500 }),
        ),
    );
    const client = createCliProxyClient({
        managementUrl: "http://127.0.0.1:8789/v0/management",
        managementKey: "local",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: memoryStore().store,
    });

    expect(await client.planModels("codex")).toEqual([]);
});
