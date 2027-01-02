import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { fleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { type AccountUsage, type TranslatorAccounts, TranslatorAccountsSchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { cliProxyManagementKey, createCliProxyClient, renderConfig, TRANSLATOR_BINARY_MISSING } from "../translator.js";

const MANAGEMENT = "http://cliproxy.test/v8/management";

interface Call {
    readonly path: string;
    readonly method: string;
    readonly authorization: string | null;
    readonly body?: Record<string, unknown>;
}

// A client over a stand-in proxy: `files` is its credential listing, `answer` everything else it is asked, by path. The
// proxy's `api-call` names the upstream URL in its body and wraps what that said, so `upstream` answers those.
interface World {
    files: Record<string, unknown>[];
    answer?: (path: string, call: Call) => Response;
    upstream?: (url: string) => object | undefined;
}
const clientOver = (world: World, over: Partial<Parameters<typeof createCliProxyClient>[0]> = {}) => {
    const calls: Call[] = [];
    // SAFETY: this stand-in answers every call the client makes; Bun's extra preconnect helper is never called.
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const path = String(input).slice(MANAGEMENT.length);
        // SAFETY: every body this client sends is a JSON object.
        const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
        const call = { path, method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization"), ...(body === undefined ? {} : { body }) };
        calls.push(call);
        if (path === "/credentials") {
            return Response.json({ files: world.files });
        }
        if (path === "/requests/api-call") {
            const said = world.upstream?.(String(body?.["url"]));
            return Response.json(said === undefined ? { status_code: 503, body: "{}" } : { status_code: 200, body: JSON.stringify(said) });
        }
        return world.answer?.(path, call) ?? Response.json({ status: "ok" });
    }) as typeof fetch;
    const client = createCliProxyClient({
        managementUrl: MANAGEMENT,
        managementKey: "management-secret",
        configPath: "/tmp/config.yaml",
        authDir: "/tmp/does-not-exist-authdir",
        usageStore: { read: async () => ({}) },
        fetchFn,
        ...over,
    });
    const readAll = async (): Promise<void> => {
        for (const target of await client.headroom.targets()) {
            await target.read();
        }
    };
    return { client, calls, readAll, to: (path: string) => calls.filter((call) => call.path === path).map((call) => call.body) };
};

// CLIProxyAPI 8.1+ hashes the management key on each config save and refuses a save that leaves its plaintext anywhere
// else in the file, so a key shared with the request bearer fails every endpoint sync; it is also the key to every
// credential the proxy holds, which a harness handed the bearer must not have.
test("keeps the management key apart from the request bearer, and out of every other line", () => {
    const config = renderConfig({ port: 8789, sandboxPort: 7777, authDir: "/agent-auth/cliproxy", apiKey: "api", managementKey: "management-only", compat: "" });

    expect(config).toContain(`config-version: 8`);
    expect(config).toMatch(/models:\n  catalog: "http:\/\/127\.0\.0\.1:7777\/translator-catalog\/[\w-]{43}"/u);
    expect(config).not.toMatch(/(?:codex|devin)-catalog/u);
    expect(config).toContain(`access:\n  api-keys:\n    - "api"`);
    expect(config).toContain(`antigravity-credits: false`);
    expect(config.split("\n").filter((line) => line.includes("management-only"))).toEqual([`  secret-key: "management-only"`]);
    expect(cliProxyManagementKey()).toMatch(/^[\w-]{43}$/);
});

test("logs once per status when the running proxy refuses the credential listing", async () => {
    const warnings: unknown[] = [];
    const { client } = clientOver(
        { files: [] },
        {
            fetchFn: Object.assign(async () => new Response("", { status: 404 }), { preconnect: fetch.preconnect }),
            logger: { warn: (...args: unknown[]) => warnings.push(args) },
        },
    );

    await client.accounts();
    await client.accounts();

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject([{ status: 404 }, expect.stringContaining("refused")]);
});

describe("signing in", () => {
    const REDIRECT = "http://localhost:51121/oauth-callback?code=abc&state=xyz";

    test.each([
        ["kimi", {}, "/oauth/auth-url?provider=kimi", { url: "https://kimi.com/device", user_code: "ABCD", state: "s" }, { url: "https://kimi.com/device", code: "ABCD", state: "s", flow: "device" }],
        ["gemini", {}, "/oauth/auth-url?provider=antigravity", { url: "https://accounts.google.com/o", state: "s" }, { url: "https://accounts.google.com/o", code: "", state: "s", flow: "redirect" }],
        // Asked for only where someone of the owner's watches loopback; the proxy reports this attempt, as it does Google's.
        ["codex", { redirect: true }, "/oauth/auth-url?provider=codex", { url: "https://auth.openai.com/o", state: "s" }, { url: "https://auth.openai.com/o", code: "", state: "s", flow: "redirect" }],
    ] as const)("%s starts through the proxy, which also says how the attempt went", async (provider, options, start, answered, flow) => {
        const { client, calls } = clientOver({ files: [], answer: (path) => Response.json(path === start ? answered : { status: "wait" }) });

        expect(await client.connect(provider, options)).toEqual(flow);
        expect(await client.status(provider, "s")).toEqual({ status: "wait" });
        expect(calls.map(({ path, authorization }) => [path, authorization])).toEqual([
            [start, "Bearer management-secret"],
            ["/oauth/status?state=s", "Bearer management-secret"],
        ]);
    });

    const loginProcess = () => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: jest.fn() });
        // SAFETY: the login reads the child's output, its exit and `kill` alone, which this stands in for.
        return { child, spawned: child as unknown as ChildProcess };
    };

    test("a ChatGPT device login hands over the code once it is whole, and is done when its helper exits cleanly", async () => {
        const { child, spawned } = loginProcess();
        const { client } = clientOver({ files: [] }, { spawnFn: (() => spawned) as typeof spawn });

        const connecting = client.connect("codex");
        child.stdout.write("Codex device URL: https://auth.openai.com/codex/device\nCodex device code: ABCD-");
        await new Promise((resolve) => setImmediate(resolve));
        child.stdout.write("EFGH\n");
        const flow = await connecting;

        expect(flow.code).toBe("ABCD-EFGH");
        expect(await client.status("codex", flow.state)).toEqual({ status: "wait" });
        child.emit("exit", 0, null);
        expect(await client.status("codex", flow.state)).toEqual({ status: "ok" });
    });

    test("of two ChatGPT device logins started at once, one is left running", async () => {
        const [one, other] = [loginProcess(), loginProcess()];
        const waiting = [one.spawned, other.spawned];
        const { client } = clientOver({ files: [] }, { spawnFn: (() => waiting.shift()) as typeof spawn });

        const connecting = Promise.all([client.connect("codex"), client.connect("codex")]);
        for (const { child } of [one, other]) {
            child.stdout.write("Codex device URL: https://auth.openai.com/codex/device\nCodex device code: ABCD-EFGH\n");
        }
        await connecting;

        expect([one.child.kill.mock.calls.length, other.child.kill.mock.calls.length]).toEqual([1, 0]);
    });

    // The two cases need different advice: a rebuild, or a moment's wait.
    test.each([
        [false, TRANSLATOR_BINARY_MISSING],
        [true, "starting up"],
    ])("a proxy that does not answer, its binary present: %p", async (present, advice) => {
        const fetchFn = (() => Promise.reject(new Error("fetch failed"))) as unknown as typeof fetch;
        const { client } = clientOver({ files: [] }, { fetchFn, binaryPresent: async () => present });

        await expect(client.connect("gemini")).rejects.toThrow(advice);
    });

    // CLIProxyAPI answers the callback OK for a Google account whose project discovery came back empty, files the
    // credential without `project_id`, and keeps handing it turns that die at "antigravity auth missing project_id".
    test("a Google sign-in that left no Antigravity project is refused by its own account's name, and benched", async () => {
        const { client, to } = clientOver({
            files: [
                // Signed in weeks ago, judged then, and out of the rotation ever since: not news about this sign-in.
                { name: "old.json", provider: "antigravity", email: "old@example.com", disabled: true },
                { name: "new.json", provider: "antigravity", email: "new@example.com" },
            ],
        });

        const failure = client.complete({ provider: "gemini", redirectUrl: REDIRECT, state: "xyz" });

        await expect(failure).rejects.toThrow(/as new@example\.com.*no Antigravity project.*antigravity\.google\.com/s);
        expect(to("/oauth/callback")).toEqual([{ provider: "antigravity", redirect_url: REDIRECT, state: "xyz" }]);
        expect(to("/credentials/status")).toEqual([{ name: "new.json", disabled: true }]);
    });

    test("a Google sign-in whose account has its project completes", async () => {
        const { client } = clientOver({ files: [{ name: "a.json", provider: "antigravity", project_id: "p" }] });

        await expect(client.complete({ provider: "gemini", redirectUrl: REDIRECT, state: "xyz" })).resolves.toBeUndefined();
    });
});

// The whole list goes each time, since the daemon owns every entry; a rejection is answered with the proxy's own words,
// the only place its cause is named.
test("an endpoint list the proxy refuses is answered in the proxy's words", async () => {
    const refusal = JSON.stringify({ error: "failed to save config" });
    const { client, to } = clientOver({ files: [], answer: () => new Response(refusal, { status: 500 }) });
    const compat = [{ name: "ollama", prefix: "ollama", "base-url": "http://127.0.0.1:11434/v1", headers: {}, keys: [], models: [] }];

    expect(await client.putEndpoints({ compat, gemini: [] })).toEqual({ ok: false, status: 500, reason: refusal });
    expect(to("/config/api-keys/openai-compatibility")).toEqual<unknown[]>([compat]);
});

test("reads Kimi's own model definitions, whoever they say owns the model", async () => {
    const model = { id: "kimi-k3", display_name: "Kimi K3", description: "Flagship", owned_by: "moonshot", thinking: { levels: ["low", "high", "max"] } };
    const { client } = clientOver({ files: [], answer: () => Response.json({ channel: "kimi", models: [model] }) });

    expect(await client.models("kimi")).toEqual([{ id: "kimi-k3", label: "Kimi K3", description: "Flagship", efforts: ["low", "high", "max"] }]);
});

test("disconnecting drops the named credential at the proxy, and none a provider merely shares the name of", async () => {
    const { client, calls } = clientOver({ files: [{ name: "a.json", provider: "antigravity" }, { name: "a.json", provider: "codex" }] });

    await client.disconnect("gemini", "a.json");
    await client.disconnect("kimi", "a.json");

    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/credentials?name=a.json"]);
});

describe("the account rows and their quota", () => {
    const FILES = [
        { name: "codex-a.json", provider: "codex", email: "chat@example.com", auth_index: "codex-index", id_token: { chatgpt_account_id: "chatgpt-account" } },
        { name: "google-a.json", provider: "antigravity", email: "google@example.com", auth_index: "google-index", project_id: "google-project" },
        { name: "grok-a.json", provider: "xai", email: "grok@example.com", auth_index: "grok-index" },
        // Benched by the proxy itself, in the shape /auth-files lists it.
        { name: "kimi-a.json", provider: "kimi", auth_index: "kimi-index", unavailable: true, status_message: "quota exceeded", next_retry_after: "2027-01-15T08:10:00Z" },
    ];

    const upstream = (url: string): object => {
        if (url === "https://chatgpt.com/backend-api/wham/usage") {
            return { rate_limit: { primary_window: { used_percent: 41, limit_window_seconds: 18_000 } } };
        }
        if (url.startsWith("https://cli-chat-proxy.grok.com/")) {
            const currentPeriod = { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-12-20T00:00:00Z", end: "2026-12-27T00:00:00Z" };
            return { config: { creditUsagePercent: 64, currentPeriod, prepaidBalance: { val: 500 } } };
        }
        return { groups: [{ displayName: "Google", buckets: [{ bucketId: "weekly", remainingFraction: 0.3 }] }] };
    };

    test("reads every account's quota through the proxy, each asked with its own credential and never ours", async () => {
        const stored: Record<string, AccountUsage> = {};
        const { client, calls, to } = clientOver({ files: FILES, upstream }, { usageStore: { read: async () => stored } });

        // Mirrors the headroom service: a target that read no pool leaves nothing recorded.
        const credited: string[] = [];
        for (const target of await client.headroom.targets()) {
            const reading = await target.read();
            credited.push(...(reading.paidCredits === true ? [target.key] : []));
            if (reading.groups.length > 0) {
                stored[target.key] = { groups: [...reading.groups], measuredAt: Date.now() };
            }
        }
        const accounts = await client.accounts();

        expect(() => TranslatorAccountsSchema.parse(accounts)).not.toThrow();
        const used = (provider: keyof TranslatorAccounts) => accounts[provider][0]?.usage?.groups.flatMap((group) => group.windows.map((window) => window.utilization));
        expect([used("codex"), used("grok"), used("gemini"), used("kimi")]).toEqual([[41], [64], [70], undefined]);
        // Namespaced by provider: shared with native accounts; a file name is unique only per provider.
        expect(Object.keys(stored).toSorted()).toEqual(["codex:codex-a.json", "gemini:google-a.json", "grok:grok-a.json"]);
        // What the reader said of paid credits reaches the sweep, which files it.
        expect(credited).toEqual(["grok:grok-a.json"]);

        const asked = (index: string) => to("/requests/api-call").find((body) => body?.["auth_index"] === index);
        expect(asked("codex-index")?.["header"]).toMatchObject({ Authorization: "Bearer $TOKEN$", "Chatgpt-Account-Id": "chatgpt-account" });
        expect(asked("google-index")).toMatchObject({ data: JSON.stringify({ project: "google-project" }) });
        // The proxy substitutes the token server-side; ours must never appear in what goes upstream.
        expect(JSON.stringify(calls.map((call) => call.body))).not.toContain("management-secret");
    });

    // An idle sandbox whose proxy is not running sent it a listing every quarter hour, for nothing.
    test("a proxy known to be down is not asked: the subscriptions come off the auth dir, and no quota is read", async () => {
        const { client, calls } = clientOver({ files: FILES }, { running: () => false });

        expect(await client.headroom.targets()).toEqual([]);
        expect(await client.accounts()).toEqual({ codex: [], grok: [], kimi: [], gemini: [] });
        expect(calls).toEqual([]);
    });

    // `accounts` gates every turn's start; the headroom service fills the store on its own triggers instead.
    test("the rows never wait on a provider, and carry the proxy's own bench of a credential", async () => {
        const { client, to } = clientOver({ files: FILES, upstream });

        const accounts = await client.accounts();

        expect(to("/requests/api-call")).toEqual([]);
        expect(accounts.kimi[0]?.cooling).toEqual({ until: 1_800_000_600, reason: "quota exceeded" });
        expect(accounts.gemini[0]).not.toHaveProperty("cooling");
        // A file the provider holds alone is what a pushed reading can be filed under.
        expect(await client.sharedUsageKey("codex")).toBe("codex:codex-a.json");
    });

    // The proxy lists such a file as active and never benches it itself, so the row and the fleet tally have to; the bench
    // also runs at boot, for the sandboxes that collected one before the sign-in guard existed.
    test("a stored Google credential with no project serves nothing and is taken out of the rotation, once", async () => {
        const { client, to } = clientOver({
            files: [
                { name: "no-project.json", provider: "antigravity", status: "active" },
                { name: "onboarded.json", provider: "antigravity", project_id: "google-project" },
                { name: "known-bad.json", provider: "antigravity", disabled: true },
                // Only Google's channel is billed to a project; no other provider is judged on one.
                { name: "kimi-a.json", provider: "kimi" },
            ],
        });

        const row = (await client.accounts()).gemini[0]!;
        // No reopen instant: nothing about waiting gives that account a project.
        expect(row.cooling).toEqual({ reason: "no Antigravity project on this Google account" });
        expect(fleetCapacity([{ account: row.name, label: row.label, usage: undefined, cooling: row.cooling }], [], { id: "gemini-3-pro" }, Date.now())).toMatchObject({ kind: "spent", reopensAt: undefined });
        expect(await client.benchUnusable()).toEqual(["no-project.json"]);
        expect(to("/credentials/status")).toEqual([{ name: "no-project.json", disabled: true }]);
    });

    // A credential the proxy kept in its rotation keeps catching turns, so a refused bench is a failure, never a name.
    test("reports a bench the proxy refused as a failure rather than as a credential taken out", async () => {
        const { client } = clientOver({ files: [{ name: "no-project.json", provider: "antigravity" }], answer: () => new Response("", { status: 404 }) });

        await expect(client.benchUnusable()).rejects.toThrow("The translator refused to bench no-project.json (404).");
    });

    // Kimi's OAuth device login writes no email and names the file `kimi-<timestamp>.json`; showing that filename in
    // pickers and account cards leaks the proxy's storage key instead of naming the subscription.
    test("names credentials without an identity after the provider instead of their auth filename", async () => {
        const { client } = clientOver({
            files: [
                { name: "kimi-1785500613247.json", provider: "kimi" },
                { name: "codex-blank.json", provider: "codex", email: "  ", label: "codex-blank.json" },
                { name: "grok-named.json", provider: "xai", email: "", label: "Work SuperGrok" },
                { name: "antigravity-ada.json", provider: "antigravity", email: "ada@example.com", label: "ignored-label" },
            ],
        });

        const accounts = await client.accounts();

        expect(accounts.kimi.map(({ name, label }) => ({ name, label }))).toEqual([{ name: "kimi-1785500613247.json", label: "Kimi Code" }]);
        expect(accounts.codex.map(({ name, label }) => ({ name, label }))).toEqual([{ name: "codex-blank.json", label: "ChatGPT" }]);
        expect(accounts.grok.map(({ name, label }) => ({ name, label }))).toEqual([{ name: "grok-named.json", label: "Work SuperGrok" }]);
        expect(accounts.gemini.map(({ name, label }) => ({ name, label }))).toEqual([{ name: "antigravity-ada.json", label: "ada@example.com" }]);
    });

    test("numbers multiple nameless credentials in filename order while keeping the listing order", async () => {
        const { client } = clientOver({
            files: [
                { name: "kimi-1785500999999.json", provider: "kimi" },
                { name: "kimi-named.json", provider: "kimi", email: "ada@example.com" },
                { name: "kimi-1785500613247.json", provider: "kimi", label: "kimi-1785500613247.json" },
            ],
        });

        const rows = (await client.accounts()).kimi.map(({ name, label }) => ({ name, label }));

        expect(rows).toEqual([
            { name: "kimi-1785500999999.json", label: "Kimi Code 2" },
            { name: "kimi-named.json", label: "ada@example.com" },
            { name: "kimi-1785500613247.json", label: "Kimi Code 1" },
        ]);
    });
});

// The proxy benches a spent credential until the reset the provider quoted and never asks upstream before then, so a
// limit reset early (spent from the provider's own page) left every turn refused locally with `model_cooldown` for days.
test.each<[string, Record<string, unknown>, number, boolean]>([
    ["lifted once a reading taken after it shows room in every pool", {}, 0, true],
    ["left while the reading still shows a spent pool", {}, 100, false],
    ["left where an operator switched the account off", { disabled: true }, 0, false],
    ["left where the listing does not date it", { updated_at: undefined }, 0, false],
    ["left where it was set after the reading was taken", { updated_at: "2999-01-01T00:00:00Z" }, 0, false],
    ["not touched where there is none", { unavailable: false, next_retry_after: undefined }, 0, false],
])("the proxy's bench of a spent account is %s", async (_case, extra, weeklyUsed, lifted) => {
    const file = {
        name: "codex-team.json",
        provider: "codex",
        auth_index: "team-index",
        unavailable: true,
        status: "error",
        status_message: "usage limit reached",
        next_retry_after: "2026-10-03T10:38:27Z",
        updated_at: "2026-09-30T11:15:03Z",
        ...extra,
    };
    const rate_limit = {
        primary_window: { used_percent: 0, limit_window_seconds: 18_000 },
        secondary_window: { used_percent: weeklyUsed, limit_window_seconds: 604_800 },
    };
    const { readAll, to } = clientOver({ files: [file], upstream: () => ({ rate_limit }) });

    await readAll();

    expect(to("/routing/cooldown/reset")).toEqual(lifted ? [{ auth_index: "team-index" }] : []);
});

// Google's ask that an account's owner verify it, kept past the proxy's own bench (translator-verification.ts) and lifted
// only by Google's own word that the account is clear (google/account-verification.ts).
describe("an account Google wants its owner to verify", () => {
    const PAGE = "https://accounts.google.com/v3/signin/continue?plt=first";
    const FRESH_PAGE = "https://accounts.google.com/v3/signin/continue?plt=second";
    const ASKED = { reason: "Verify your account to continue.", verify: PAGE };
    const REFUSAL = JSON.stringify({
        error: {
            code: 403,
            message: "Verify your account to continue.",
            status: "PERMISSION_DENIED",
            details: [{ reason: "VALIDATION_REQUIRED", metadata: { validation_url: PAGE } }],
        },
    });
    const googleFile = (extra: Record<string, unknown> = {}) => ({
        name: "google-verify.json",
        provider: "antigravity",
        auth_index: "google-verify-index",
        project_id: "google-project",
        status: "active",
        updated_at: "2026-09-30T11:15:03Z",
        ...extra,
    });
    // The proxy resting the credential on the refusal that asked.
    const benchedFile = () => googleFile({ unavailable: true, status: "error", status_message: REFUSAL });
    // Google's `loadCodeAssist` answer: waiting on the owner at `page`, or clear.
    const waitingAt = (page: string) => ({ ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", tierId: "free-tier", validationUrl: page }] });
    const CLEAR = { currentTier: { id: "free-tier" }, allowedTiers: [{ id: "free-tier" }] };

    // `load` is what Google says of the account, undefined where it does not answer. Its quota endpoint answers every pool
    // full, as it does for an account it refuses every turn.
    const google = (file: Record<string, unknown>, load?: object) => {
        const said = { load };
        const world: World = {
            files: [file],
            upstream: (url) => (url.endsWith(":loadCodeAssist") ? said.load : { groups: [{ displayName: "Google", buckets: [{ bucketId: "weekly", remainingFraction: 1 }] }] }),
        };
        const over = clientOver(world);
        return { ...over, said, world, cooling: async () => (await over.client.accounts()).gemini[0]?.cooling, lifts: () => over.to("/routing/cooldown/reset") };
    };

    test("the quota read gets the active Google tier from the same call that checks verification", async () => {
        const { client, said, to } = google(googleFile(), CLEAR);
        const [target] = await client.headroom.targets();
        expect(await target!.read()).toMatchObject({ freeTier: true });
        expect(to("/requests/api-call").filter((call) => String(call?.["url"]).endsWith(":loadCodeAssist"))).toHaveLength(1);
        said.load = { currentTier: { id: "standard-tier" }, paidTier: { id: "g1-pro-tier" } };
        expect(await target!.read()).toMatchObject({ freeTier: false });
        said.load = undefined;
        expect(await target!.read()).not.toHaveProperty("freeTier");
    });

    test("keeps the Verify link on the row once the proxy's bench lapses", async () => {
        const { world, cooling } = google(benchedFile());
        expect(await cooling()).toEqual(ASKED);

        // The proxy's retry clock ran out, or it restarted: it serves the credential as if nothing had been asked.
        world.files = [googleFile()];

        expect(await cooling()).toEqual(ASKED);
    });

    test("only Google's word that the account is clear lifts the bench: not a full quota, nor a check that could not be made", async () => {
        const { said, world, readAll, cooling, lifts } = google(benchedFile());
        await readAll();
        expect(lifts()).toEqual([]);
        expect(await cooling()).toEqual(ASKED);

        // The newest page Google named is the one the row offers.
        said.load = waitingAt(FRESH_PAGE);
        await readAll();
        expect(lifts()).toEqual([]);
        expect((await cooling())?.verify).toBe(FRESH_PAGE);

        said.load = CLEAR;
        await readAll();
        expect(lifts()).toEqual([{ auth_index: "google-verify-index" }]);
        world.files = [googleFile()];
        expect(await cooling()).toBeUndefined();
    });

    test("an account Google flags between turns gets its Verify link at its next read, before any turn is sent there", async () => {
        const { readAll, cooling } = google(googleFile(), waitingAt(PAGE));
        expect(await cooling()).toBeUndefined();

        await readAll();

        expect(await cooling()).toEqual(ASKED);
    });

    test("a refusal the gateway was handed keeps the ask; one naming no page is no such refusal", async () => {
        const { client, cooling } = google(googleFile());

        expect(await client.verificationWanted("google-verify.json", JSON.stringify({ error: { code: 403, message: "Forbidden" } }))).toBe(false);
        expect(await cooling()).toBeUndefined();
        expect(await client.verificationWanted("google-verify.json", REFUSAL)).toBe(true);
        expect(await cooling()).toEqual(ASKED);
    });

    test("asked of one account, answers what Google says of it now and settles it, reading no other", async () => {
        const { client, said, world, cooling, to } = google(benchedFile(), waitingAt(FRESH_PAGE));
        world.files = [...world.files, googleFile({ name: "google-other.json", auth_index: "google-other-index" })];
        const ask = () => client.checkVerification("gemini", "google-verify.json");

        expect(await ask()).toBe("wanted");
        expect((await cooling())?.verify).toBe(FRESH_PAGE);
        said.load = {};
        expect(await ask()).toBe("unanswered");
        said.load = CLEAR;
        expect(await ask()).toBe("clear");
        world.files = [googleFile()];
        expect(await cooling()).toBeUndefined();

        expect(new Set(to("/requests/api-call").map((call) => call?.["auth_index"]))).toEqual(new Set(["google-verify-index"]));
        expect(await client.checkVerification("gemini", "gone.json")).toBeUndefined();
    });

    test("an operator's switch stays the operator's, whatever is asked", async () => {
        const { client, cooling } = google(googleFile({ disabled: true }));
        await client.verificationWanted("google-verify.json", REFUSAL);

        expect(await cooling()).toEqual({ reason: "disabled in the translator" });
    });
});

describe("the models a provider's credentials run", () => {
    const holding = (files: Record<string, unknown>[], registered: Readonly<Record<string, readonly string[]>>) => {
        const world: World = {
            files,
            answer: (path) => {
                const list = registered[new URL(path, "http://x").searchParams.get("name") ?? ""];
                return list === undefined ? new Response("", { status: 500 }) : Response.json({ models: list.map((id) => ({ id })) });
            },
        };
        return { world, ...clientOver(world) };
    };

    // The proxy's /v1/models drops a model while its only credential is benched, so coverage is read per credential.
    test("are what every enabled credential is registered for, benched or not, and none when the proxy cannot say", async () => {
        const { client } = holding(
            [
                { name: "codex-team.json", provider: "codex", unavailable: true, status: "error" },
                { name: "codex-free.json", provider: "codex" },
                { name: "codex-off.json", provider: "codex", disabled: true },
                { name: "kimi-1.json", provider: "kimi" },
            ],
            { "codex-team.json": ["gpt-6.1-sol", "gpt-5.5"], "codex-free.json": ["gpt-6-luna", "gpt-5.5"], "codex-off.json": ["gpt-retired"] },
        );

        expect((await client.planModels("codex")).toSorted()).toEqual(["gpt-5.5", "gpt-6-luna", "gpt-6.1-sol"]);
        expect(await client.planModels("kimi")).toEqual([]);
    });

    // 2026-11-20: ChatGPT refused GPT-6.1-Terra on a Free sign-in the translator listed it for; the gateway reports it.
    test("a model the provider refused on a credential leaves its row, and is withdrawn once no credential lists it", async () => {
        const { world, client } = holding(
            [
                { name: "codex-team.json", provider: "codex" },
                { name: "codex-free.json", provider: "codex" },
            ],
            { "codex-team.json": ["gpt-6.1-terra", "gpt-6-luna"], "codex-free.json": ["gpt-6.1-terra", "gpt-6-luna"] },
        );

        await client.refuseModel("codex-free.json", "gpt-6.1-terra");

        expect((await client.accounts()).codex.find((row) => row.name === "codex-free.json")?.models).toEqual(["gpt-6-luna"]);
        // The Team sign-in still runs it: on the plan, and not withdrawn.
        expect(await client.planModels("codex")).toContain("gpt-6.1-terra");
        expect(await client.refusedModels("codex")).toEqual([]);
        world.files = [{ name: "codex-free.json", provider: "codex" }];
        expect(await client.refusedModels("codex")).toEqual(["gpt-6.1-terra"]);
    });
});
