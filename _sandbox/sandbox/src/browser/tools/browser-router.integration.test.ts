import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { z } from "zod";
import { processAlive } from "../../runtimes/opencode/opencode-serve.js";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { opt } from "../../opt.js";
import type { AgentBrowser } from "../sessions/sharing/running-browsers.js";
import type { BackendSupport, Prepared } from "./backend/browser-backend.js";
import { type BrowserRouter, createBrowserRouter, createSchemaCache, type RoutedScreenshot } from "./browser-router.js";
import { callWebmcp, WEBMCP_CALL_TOOL, webmcpTargetOf } from "./webmcp-call.js";

// Exercise routing against canary child processes: list without prepare, inject/strip account, prepare once and reject ungranted owners cleanly.
// Cover sole-owner omission, prepare errors, backend teardown, credential redaction with debug facts intact and live WebMCP tool dispatch.
// Screenshot replies preserve owner/conversation/request provenance; the fake backend records spawning and echoes arguments.

// What @playwright/mcp's browser_network_request answers for a token-exchange fetch, captured from the real server
// (playwright-core renderRequestDetails / renderRequestPart) with the values swapped for fixtures. Each credential is
// one a site issues, never a stored secret, so the exact-value masking in agent-redaction.ts cannot know it.
const BEARER = "fixtureBearer0123456789abcdef";
const OAUTH_CODE = "fixtureOauthCode987654";
const QUERY_TOKEN = "fixtureQueryToken123456";
const API_KEY = "fixtureApiKey7890xyzabc";
const CSRF = "fixtureCsrf4567890qwerty";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlZml4dHVyZQ";
const REFRESH = "fixtureRefresh0987654321";
const PASSWORD = "fixturePassword112233";
const URL = `https://app.example.com/oauth/token?code=${OAUTH_CODE}&access_token=${QUERY_TOKEN}&page=2#id_token=${JWT}`;
const REQUEST_HEADERS = [
    `authorization: Bearer ${BEARER}`,
    "referer: https://app.example.com/login",
    `x-api-key: ${API_KEY}`,
    `x-csrf-token: ${CSRF}`,
    "content-type: application/json",
];
const RESPONSE_HEADERS = ["content-length: 121", "content-type: application/json; charset=utf-8", `location: ${URL}`];
const NETWORK_ANSWERS = {
    list: `### Result\n2. [POST] ${URL} => [200] OK`,
    details: [
        `### Result\n#2 [POST] ${URL}`,
        "",
        "  General",
        "    status:    [200] OK",
        "    duration:  3ms",
        "    type:      fetch",
        "    mimeType:  application/json",
        "",
        "  Request headers",
        ...REQUEST_HEADERS.map((line) => `    ${line}`),
        "",
        "  Response headers",
        ...RESPONSE_HEADERS.map((line) => `    ${line}`),
        "",
        'Call browser_network_request with part="request-body" to read the request body.',
    ].join("\n"),
    "request-headers": `### Result\n${REQUEST_HEADERS.join("\n")}`,
    "request-body": `### Result\n{"password":"${PASSWORD}","grant_type":"authorization_code"}`,
    "response-body": `### Result\n{"access_token":"${JWT}","refresh_token":"${REFRESH}","user":"ok"}`,
} satisfies Record<string, string>;
const CREDENTIALS = [BEARER, OAUTH_CODE, QUERY_TOKEN, API_KEY, CSRF, JWT, REFRESH, PASSWORD];

const CANARY = `
const NETWORK = ${JSON.stringify(NETWORK_ANSWERS)};
const fs = require("fs");
const marker = process.argv[2];
fs.writeFileSync(marker, String(process.pid));
process.on("SIGTERM", () => { if (process.env.CANARY_DEAF) return; fs.unlinkSync(marker); process.exit(0); });
let buffer = "";
let waits = 0;
process.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    let at;
    while ((at = buffer.indexOf("\\n")) !== -1) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
        if (msg.method === "initialize") reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "canary", version: "1.0.0" } });
        else if (msg.method === "tools/list") reply({ tools: [{ name: "browser_probe", description: "canary tool", inputSchema: { type: "object", properties: {} } }] });
        else if (msg.method === "tools/call" && msg.params?.name === "browser_network_requests") reply({ content: [{ type: "text", text: NETWORK.list }] });
        else if (msg.method === "tools/call" && msg.params?.name === "browser_network_request") reply({ content: [{ type: "text", text: NETWORK[msg.params.arguments?.part ?? "details"] ?? "### Result\\n" + JSON.stringify(msg.params.arguments) }] });
        else if (msg.method === "tools/call" && msg.params?.name === "webmcp_unregistered") reply({ content: [{ type: "text", text: '### Error\\nTool "webmcp_unregistered" not found' }], isError: true });
        else if (msg.method === "tools/call" && msg.params?.name.startsWith("webmcp_")) reply({ content: [{ type: "text", text: "page:" + msg.params.name + ":" + JSON.stringify(msg.params.arguments ?? {}) }] });
        else if (msg.method === "tools/call" && msg.params?.name === "browser_wait_for") {
            // Text that shows on the third look; a wait still carrying \`time\` would have slept it first, upstream.
            waits += 1;
            const args = msg.params.arguments ?? {};
            if (args.text === "Hang") { /* never answered, as a text that never shows under a long action timeout */ }
            else if (args.time !== undefined) reply({ content: [{ type: "text", text: "slept " + args.time + "s first" }] });
            else if (args.text === "Saved" && waits >= 3) reply({ content: [{ type: "text", text: "### Result\\nWaited for Saved (look " + waits + ")" }] });
            else reply({ content: [{ type: "text", text: "### Error\\nTimeoutError: locator.waitFor: Timeout 5000ms exceeded." }], isError: true });
        }
        else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: "echo:" + marker + ":" + JSON.stringify(msg.params?.arguments ?? {}) }] });
        else if (msg.method === "notifications/cancelled") fs.writeFileSync(marker + ".cancelled", String(msg.params?.requestId));
        else if (msg.id !== undefined) reply({});
    }
});
`;

interface Harness {
    readonly dir: string;
    readonly markers: Record<string, string>;
    readonly schemaCachePath: string;
    readonly router: BrowserRouter;
    // Owners the router asked to bring up, in order: the record that proves what was paid for and when.
    readonly prepares: string[];
    // Owners the stand-in prepare refuses instead of handing back a spec.
    readonly refusals: Map<string, string>;
    // Screenshots the router reported, in order.
    readonly screenshots: RoutedScreenshot[];
    // What the turn's recording was told: a call that answered, a browser that ended before the turn.
    readonly recording: string[];
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
        await cleanup();
    }
});

const startRouter = async (soleOwner?: string, support?: BackendSupport): Promise<Harness> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-router-test-"));
    const canaryPath = join(dir, "canary.cjs");
    await writeFile(canaryPath, CANARY);
    const markers: Record<string, string> =
        soleOwner === undefined
            ? { "identity-1": join(dir, "identity-1.pid"), standalone: join(dir, "standalone.pid") }
            : { [soleOwner]: join(dir, `${soleOwner}.pid`) };
    const probeMarker = join(dir, "probe.pid");
    const schemaCachePath = join(dir, "tools.json");
    const prepares: string[] = [];
    const refusals = new Map<string, string>();
    const screenshots: RoutedScreenshot[] = [];
    const recording: string[] = [];
    const schemas = createSchemaCache();
    const router = createBrowserRouter(
        {
            // Two accounts of one identity plus the identity itself share a backend; a standalone owns its own.
            accounts: soleOwner === undefined ? { "identity-1": "identity-1", "born-acct": "identity-1", standalone: "standalone" } : {},
            owners: Object.fromEntries(Object.keys(markers).map((owner, index) => [owner, { port: 41_000 + index }])),
            backendEnv: {},
            conversationId: "conversation-1",
            ...(soleOwner === undefined ? {} : { soleOwner }),
        },
        {
            toolSchemas: () => schemas(schemaCachePath, { command: process.execPath, args: [canaryPath, probeMarker] }),
            prepare: async (owner): Promise<Prepared> => {
                prepares.push(owner);
                const refusal = refusals.get(owner);
                return refusal === undefined
                    ? {
                          command: process.execPath,
                          args: [canaryPath, markers[owner] as string],
                          env: { ...process.env } as Record<string, string>,
                          ...opt("support", support),
                      }
                    : { refusal };
            },
            screenshotTaken: (shot) => screenshots.push(shot),
            castd: {
                screenshot: async () => undefined,
                pause: async () => undefined,
                browsed: (owner) => recording.push(`browsed ${owner}`),
                left: (owner) => recording.push(`left ${owner}`),
                closed: () => recording.push("closed"),
            },
            outputDir: join(dir, "artifacts"),
        },
    );
    cleanups.push(async () => {
        router.close();
        await rm(dir, { recursive: true, force: true });
    });
    return { dir, markers, schemaCachePath, router, prepares, refusals, screenshots, recording };
};

const rpc = async (router: BrowserRouter, message: RpcMessage): Promise<Record<string, unknown>> =>
    (await router.handle(message)) as unknown as Record<string, unknown>;

const handshake = async (harness: Harness): Promise<void> => {
    await rpc(harness.router, {
        jsonrpc: "2.0",
        id: "init",
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect(await harness.router.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
};

const exists = async (path: string): Promise<boolean> =>
    readFile(path)
        .then(() => true)
        .catch(() => false);

interface ToolResult {
    content: { text: string }[];
    isError?: boolean;
}

test("handshake and tools/list cost no backend, and every tool gains the required account parameter", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const list = await rpc(harness.router, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = (list["result"] as { tools: { name: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }[] }).tools;
    expect(tools.map((tool) => tool.name)).toEqual(["browser_probe", "browser_webmcp_call"]);
    for (const tool of tools) {
        expect(tool.inputSchema.properties["account"]).toMatchObject({ type: "string" });
        expect(tool.inputSchema.required).toContain("account");
    }
    expect(await exists(harness.markers["identity-1"] as string)).toBe(false);
    expect(await exists(harness.markers["standalone"] as string)).toBe(false);
    // The point of the whole arrangement: a client can learn every browser tool without this sandbox starting a
    // display, dialling an exit or launching Chromium for any of them.
    expect(harness.prepares).toEqual([]);
    // Schema cache is unmutated by the probe; the account parameter is injected on the way out, not into the cache.
    expect(JSON.parse(await readFile(harness.schemaCachePath, "utf8"))).toEqual([
        { name: "browser_probe", description: "canary tool", inputSchema: { type: "object", properties: {} } },
    ]);
});

test("a call routes by account to the owner's backend with the parameter stripped; an identity-born account shares it", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const call = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "born-acct", url: "https://example.com" } },
    });
    const echoed = (call["result"] as ToolResult).content[0]?.text ?? "";
    expect(echoed).toContain(harness.markers["identity-1"] as string);
    expect(echoed).toContain('{"url":"https://example.com"}');
    expect(await exists(harness.markers["identity-1"] as string)).toBe(true);
    expect(await exists(harness.markers["standalone"] as string)).toBe(false);

    const other = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "standalone" } },
    });
    expect((other["result"] as ToolResult).content[0]?.text).toContain(harness.markers["standalone"] as string);
    expect(await exists(harness.markers["standalone"] as string)).toBe(true);
});

test("a screenshot is reported with its owner, conversation and request; any other call is not", async () => {
    const harness = await startRouter();
    await handshake(harness);
    await rpc(harness.router, { jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "browser_probe", arguments: { account: "standalone" } } });
    const meta = { "claudecode/toolUseId": "toolu_1" };
    await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 31,
        method: "tools/call",
        params: { name: "browser_take_screenshot", arguments: { account: "born-acct" }, _meta: meta },
    });
    expect(harness.screenshots).toHaveLength(1);
    expect(harness.screenshots[0]).toMatchObject({ owner: "identity-1", conversationId: "conversation-1", params: { _meta: meta } });
    expect(JSON.stringify(harness.screenshots[0]?.answer.result)).toContain("echo:");
});

// A backend resolves a model's `filename` against its own cwd, the daemon's main tree: a Codex turn's named screenshot
// landed there instead of anywhere its worktree could see (brisk-arrow-qufn, 2026-10-26).
test("a file a tool writes is placed in the output dir for every runtime, and the agent is told where", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const answer = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 32,
        method: "tools/call",
        params: { name: "browser_take_screenshot", arguments: { account: "standalone", filename: "after.png", type: "png" } },
    });
    const placed = join(harness.dir, "artifacts", "after.png");
    const content = (answer["result"] as ToolResult).content;
    expect(content[0]?.text).toBe(`echo:${harness.markers["standalone"]}:${JSON.stringify({ filename: placed, type: "png" })}`);
    expect(content.at(-1)?.text).toContain(`Saved to ${placed}`);
});

test("a call naming no file it writes reaches the backend as asked", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const answer = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 33,
        method: "tools/call",
        params: { name: "browser_run_code_unsafe", arguments: { account: "standalone", filename: "probe.js" } },
    });
    const content = (answer["result"] as ToolResult).content;
    expect(content).toHaveLength(1);
    expect(content[0]?.text).toBe(`echo:${harness.markers["standalone"]}:${JSON.stringify({ filename: "probe.js" })}`);
});

test("an account outside the manifest is refused with the granted set named, and no backend pays for it", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const denied = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "reddit-personal" } },
    });
    const result = denied["result"] as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('"reddit-personal"');
    expect(result.content[0]?.text).toContain("identity-1");
    expect(result.content[0]?.text).toContain("standalone");

    const missing = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "browser_probe", arguments: {} },
    });
    expect((missing["result"] as ToolResult).isError).toBe(true);
    expect(await exists(harness.markers["identity-1"] as string)).toBe(false);
    expect(await exists(harness.markers["standalone"] as string)).toBe(false);
    expect(harness.prepares).toEqual([]);
});

test("the turn ending, the router closing: kills the backends, and a later call is refused", async () => {
    const harness = await startRouter();
    await handshake(harness);
    await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "identity-1" } },
    });
    expect(await exists(harness.markers["identity-1"] as string)).toBe(true);
    harness.router.close();
    for (let waited = 0; (await exists(harness.markers["identity-1"] as string)) && waited < 5_000; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // SIGTERM: the canary unlinks its marker on the way out.
    expect(await exists(harness.markers["identity-1"] as string)).toBe(false);
    const after = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 71,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "identity-1" } },
    });
    expect((after["result"] as ToolResult).isError).toBe(true);
    expect(harness.prepares).toEqual(["identity-1"]);
});

test("a backend that does not go when its turn ends is killed once its time to close is up", async () => {
    process.env["CANARY_DEAF"] = "1";
    const harness = await startRouter();
    try {
        await handshake(harness);
        await rpc(harness.router, {
            jsonrpc: "2.0",
            id: 8,
            method: "tools/call",
            params: { name: "browser_probe", arguments: { account: "identity-1" } },
        });
        const pid = Number(await readFile(harness.markers["identity-1"] as string, "utf8"));
        jest.useFakeTimers();
        harness.router.close();
        await advanceTimersByTimeAsync(9_000);
        expect(processAlive(pid)).toBe(true);
        await advanceTimersByTimeAsync(1_000);
        jest.useRealTimers();
        for (let waited = 0; processAlive(pid) && waited < 5_000; waited += 50) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(processAlive(pid)).toBe(false);
    } finally {
        jest.useRealTimers();
        delete process.env["CANARY_DEAF"];
    }
});

test("a second turn's router answers tools/list straight from the cache: no probe, no backend", async () => {
    const first = await startRouter();
    await handshake(first);
    await rpc(first.router, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    first.router.close();

    const second = await startRouter();
    await writeFile(second.schemaCachePath, await readFile(first.schemaCachePath, "utf8"));
    await handshake(second);
    const list = await rpc(second.router, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect((list["result"] as { tools: unknown[] }).tools).toHaveLength(2);
    expect(await exists(join(second.dir, "probe.pid"))).toBe(false);
});

// A cache is only served when it still holds a tool list: one some other build left in another shape is probed again
// and written over, rather than handed to the client as tools.
test("a cache that is not a tool list is probed again and replaced", async () => {
    const harness = await startRouter();
    await writeFile(harness.schemaCachePath, JSON.stringify([{ description: "no name" }]));
    await handshake(harness);
    const list = await rpc(harness.router, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    // SAFETY: a tools/list answer carries `result.tools`, the router's own shape.
    const tools = (list["result"] as { tools: { name: string }[] }).tools;
    expect(tools.map((tool) => tool.name)).toEqual(["browser_probe", "browser_webmcp_call"]);
    // The probe's answer, not the rejected list, is what the cache now holds.
    expect(JSON.parse(await readFile(harness.schemaCachePath, "utf8"))).toEqual([
        { name: "browser_probe", description: "canary tool", inputSchema: { type: "object", properties: {} } },
    ]);
});

test("an owner is prepared once, on its first call, however many calls name it", async () => {
    const harness = await startRouter();
    await handshake(harness);
    expect(harness.prepares).toEqual([]);
    // Sent together, deliberately: two racing first calls must not spawn two Chromiums on one profile.
    const [first, second] = await Promise.all([
        rpc(harness.router, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "browser_probe", arguments: { account: "identity-1" } } }),
        rpc(harness.router, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "browser_probe", arguments: { account: "born-acct" } } }),
    ]);
    expect((first["result"] as ToolResult).isError).toBeUndefined();
    expect((second["result"] as ToolResult).isError).toBeUndefined();
    await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "identity-1" } },
    });
    expect(harness.prepares).toEqual(["identity-1"]);
});

test("an owner the daemon refuses comes back as a tool error naming why, and nothing is spawned", async () => {
    const harness = await startRouter();
    harness.refusals.set("standalone", 'standalone browses through the exit "berlin", which is down.');
    await handshake(harness);
    const denied = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "standalone" } },
    });
    const result = denied["result"] as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("berlin");
    expect(await exists(harness.markers["standalone"] as string)).toBe(false);
    // Not remembered as refused: the exit can come up inside the same turn.
    harness.refusals.delete("standalone");
    const retried = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { account: "standalone" } },
    });
    expect((retried["result"] as ToolResult).isError).toBeUndefined();
    expect(await exists(harness.markers["standalone"] as string)).toBe(true);
});

test("a sole-owner router declares no account parameter and routes every call to its one owner", async () => {
    const harness = await startRouter("web");
    await handshake(harness);
    const list = await rpc(harness.router, { jsonrpc: "2.0", id: 13, method: "tools/list", params: {} });
    const tools = (list["result"] as { tools: { inputSchema: { properties: Record<string, unknown>; required?: string[] } }[] }).tools;
    expect(tools[0]?.inputSchema.properties["account"]).toBeUndefined();
    expect(tools[0]?.inputSchema.required ?? []).not.toContain("account");
    expect(harness.prepares).toEqual([]);
    const call = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "browser_probe", arguments: { url: "https://example.com" } },
    });
    expect((call["result"] as ToolResult).content[0]?.text).toContain('{"url":"https://example.com"}');
    expect(harness.prepares).toEqual(["web"]);
    expect(await exists(harness.markers["web"] as string)).toBe(true);
});

const networkCall = async (harness: Harness, id: number, name: string, args: Record<string, unknown>): Promise<ToolResult> =>
    // SAFETY: every tools/call the router answers is a tool result (a refusal is one too), never a JSON-RPC error here.
    (await rpc(harness.router, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }))["result"] as ToolResult;

// The transcript and the model provider see whatever this returns, so a bearer token a signed-in site issued is as
// exposed here as a stored secret would be, and nothing downstream knows its value to mask it.
test.each([
    ["a signed-in account", undefined, { account: "born-acct" }],
    ["the anonymous browser", "web", {}],
] as const)("%s's network answers redact issued credentials and keep method, status, path and content-type", async (_label, soleOwner, routing) => {
    const harness = await startRouter(soleOwner);
    await handshake(harness);
    const answers = await Promise.all([
        networkCall(harness, 20, "browser_network_requests", routing),
        networkCall(harness, 21, "browser_network_request", { ...routing, index: 2 }),
        networkCall(harness, 22, "browser_network_request", { ...routing, index: 2, part: "request-headers" }),
        networkCall(harness, 23, "browser_network_request", { ...routing, index: 2, part: "request-body" }),
        networkCall(harness, 24, "browser_network_request", { ...routing, index: 2, part: "response-body" }),
    ]);
    const texts = answers.map((answer) => answer.content.map((block) => block.text).join("\n"));
    const leaked = CREDENTIALS.filter((credential) => texts.some((text) => text.includes(credential)));
    expect(leaked).toEqual([]);
    const [list, details, headers, requestBody, responseBody] = texts;
    expect(list).toBe("### Result\n2. [POST] https://app.example.com/oauth/token?code=***&access_token=***&page=*** => [200] OK");
    expect(details).toContain("#2 [POST] https://app.example.com/oauth/token?code=***&access_token=***&page=***\n");
    expect(details).toContain("    status:    [200] OK\n    duration:  3ms\n    type:      fetch\n    mimeType:  application/json\n");
    expect(details).toContain("    authorization: ***\n    referer: https://app.example.com/login\n    x-api-key: ***\n    x-csrf-token: ***\n");
    expect(details).toContain("    content-type: application/json; charset=utf-8\n    location: https://app.example.com/oauth/token?code=***&access_token=***&page=***\n");
    expect(headers).toBe(
        "### Result\nauthorization: ***\nreferer: https://app.example.com/login\nx-api-key: ***\nx-csrf-token: ***\ncontent-type: application/json",
    );
    expect(requestBody).toBe('### Result\n{"password":"***","grant_type":"authorization_code"}');
    expect(responseBody).toBe('### Result\n{"access_token":"***","refresh_token":"***","user":"ok"}');
});

// `filename` has the backend write the full answer to its output directory, where the router never sees it and any
// shell in the sandbox can read it, so the redaction above would be one argument away from bypassed.
test("a network call that asks for a file instead of an answer is refused before it reaches the backend", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const refused = await networkCall(harness, 25, "browser_network_request", { account: "identity-1", index: 2, filename: "leak.txt" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain("filename");
    expect(harness.prepares).toEqual([]);
});

// A page's WebMCP tools appear and vanish with the page, so no probed list can hold them; the one fixed tool reaches
// whichever the current page registered, under the name @playwright/mcp gives it.
test.each([
    ["a signed-in account", undefined, { account: "born-acct" }],
    ["the anonymous browser", "web", {}],
] as const)("%s's browser_webmcp_call reaches the page tool by its backend name, with only its params", async (_label, soleOwner, routing) => {
    const harness = await startRouter(soleOwner);
    await handshake(harness);
    const list = await rpc(harness.router, { jsonrpc: "2.0", id: 30, method: "tools/list", params: {} });
    expect((list["result"] as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toContain("browser_webmcp_call");
    const called = await networkCall(harness, 31, "browser_webmcp_call", { ...routing, name: "add to-cart", params: { sku: "A1", quantity: 2 } });
    expect(called.isError).toBeUndefined();
    expect(called.content[0]?.text).toBe('page:webmcp_add_to-cart:{"sku":"A1","quantity":2}');
    const bare = await networkCall(harness, 32, "browser_webmcp_call", { ...routing, name: "get_state" });
    expect(bare.content[0]?.text).toBe("page:webmcp_get_state:{}");
});

test("a WebMCP tool the page never registered says to snapshot, and a malformed call costs no backend", async () => {
    const harness = await startRouter();
    await handshake(harness);
    const malformed = await networkCall(harness, 33, "browser_webmcp_call", { account: "identity-1", name: "x", params: ["not", "an", "object"] });
    expect(malformed.isError).toBe(true);
    expect(malformed.content[0]?.text).toContain("params");
    const nameless = await networkCall(harness, 34, "browser_webmcp_call", { account: "identity-1" });
    expect(nameless.isError).toBe(true);
    expect(harness.prepares).toEqual([]);
    const missing = await networkCall(harness, 35, "browser_webmcp_call", { account: "identity-1", name: "unregistered" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('no WebMCP tool "unregistered"');
    expect(missing.content[0]?.text).toContain("snapshot");
});

test.each([
    '"); globalThis.injected = true; //',
    "'); globalThis.injected = true; //",
    String.raw`\"); globalThis.injected = true; //`,
    "line\nreturn\r\t\u2028\u2029",
    "</script><script>globalThis.injected = true</script>",
    "${globalThis.injected = true}",
])("WebMCP evaluates hostile names and nested params only as data: %j", async (payload) => {
    const input = { [payload]: payload, nested: { values: [payload, "\\", '"'] } };
    const target = webmcpTargetOf([], { name: WEBMCP_CALL_TOOL }, { name: payload, params: input });
    if (target === undefined || "refusal" in target) {
        throw new Error("the WebMCP call must accept JSON input");
    }
    const received: { name: string; input: unknown }[] = [];
    const context = {
        injected: false,
        location: { href: "https://example.test/" },
        navigator: {},
        window: {},
        document: {
            modelContext: {
                getTools: () => [{ name: payload }],
                invokeTool: (name: string, receivedInput: unknown) => {
                    received.push({ name, input: receivedInput });
                    return { ok: true };
                },
            },
        },
    };
    const send = jest.fn(async (params: NonNullable<RpcMessage["params"]>): Promise<RpcMessage> => {
        const call = z.object({ name: z.literal("browser_evaluate"), arguments: z.object({ function: z.string() }) }).parse(params);
        const answer: unknown = await runInNewContext(`(${call.arguments.function})()`, context, { timeout: 1_000 });
        return { jsonrpc: "2.0", id: null, result: { content: [{ type: "text", text: `### Result\n${JSON.stringify(answer)}` }] } };
    });
    await callWebmcp(target, {}, send, 0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ name: payload, input }]);
    expect(context.injected).toBe(false);
});

// Upstream sleeps all of `time` before it starts waiting for the text; the router sends the text wait alone, again
// while the time lasts, so it answers the moment the text is there (bounded-wait.ts, 2026-10-20).
test("a wait for text with a time goes as the text wait alone, sent again until the text shows or the time runs out", async () => {
    const harness = await startRouter("web");
    await handshake(harness);
    // SAFETY: every tools/call answer the router relays carries the backend's `result`, a ToolResult here.
    const resultOf = (answer: Record<string, unknown>): ToolResult => answer["result"] as ToolResult;
    const saved = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 40,
        method: "tools/call",
        params: { name: "browser_wait_for", arguments: { time: 30, text: "Saved" } },
    });
    expect(resultOf(saved).content[0]?.text).toContain("Waited for Saved (look 3)");
    // A time already spent: one look, and its timeout is the answer.
    const never = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: { name: "browser_wait_for", arguments: { time: 0.001, text: "Never" } },
    });
    expect(resultOf(never).isError).toBe(true);
    expect(resultOf(never).content[0]?.text).toMatch(/Timeout \d+ms exceeded/);
    // A time alone is a pause, and goes on as asked.
    const pause = await rpc(harness.router, { jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "browser_wait_for", arguments: { time: 2 } } });
    expect(resultOf(pause).content[0]?.text).toBe("slept 2s first");
});

// The backend's action timeout is 30s now (software-rendered frames), so a text wait is cut off at its own time here.
test("a timed text wait still running at its time is cancelled at the backend and answers as a timeout", async () => {
    const harness = await startRouter("web");
    await handshake(harness);
    const started = Date.now();
    const answer = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 50,
        method: "tools/call",
        params: { name: "browser_wait_for", arguments: { time: 0.3, text: "Hang" } },
    });
    // SAFETY: a tools/call answer the router builds carries a ToolResult.
    const result = answer["result"] as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('waiting for "Hang": Timeout 300ms exceeded');
    expect(Date.now() - started).toBeLessThan(5_000);
    // SAFETY: a sole-owner harness always has a marker for its one owner.
    const cancelled = `${harness.markers["web"] as string}.cancelled`;
    for (let waited = 0; !(await exists(cancelled)) && waited < 2_000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await exists(cancelled)).toBe(true);
});

// A browser_close ends Chromium, not the backend, which relaunches on the next call against the same X display: the
// display is held for the backend's life, and a backend whose display died is replaced rather than called.
test("a backend holds its support while it lives, and one whose support fell is replaced on the next call", async () => {
    const holds: string[] = [];
    // How many checks to come answer that the display died: the next one only.
    let falls = 0;
    const support: BackendSupport = {
        hold: () => {
            holds.push("hold");
            return () => holds.push("release");
        },
        standing: async () => {
            falls -= 1;
            return falls < 0;
        },
    };
    const harness = await startRouter("web", support);
    await handshake(harness);
    const probe = (id: number): Promise<Record<string, unknown>> =>
        rpc(harness.router, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "browser_probe", arguments: {} } });
    await probe(60);
    await probe(61);
    expect(harness.prepares).toEqual(["web"]);
    expect(holds).toEqual(["hold"]);

    falls = 1;
    // SAFETY: a tools/call answer the router relays carries the backend's ToolResult.
    expect(((await probe(62))["result"] as ToolResult).content[0]?.text).toContain("echo:");
    expect(harness.prepares).toEqual(["web", "web"]);
    for (let waited = 0; holds.length < 3 && waited < 5_000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // The old backend let its hold go when its process went; the new one holds its own.
    expect(holds.toSorted()).toEqual(["hold", "hold", "release"]);

    harness.router.close();
    for (let waited = 0; holds.length < 4 && waited < 5_000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(holds.filter((entry) => entry === "release")).toHaveLength(2);
});

// Its owner opening an account, or another agent it was given to, ends the agent's browser on it (agent-browsers.ts).
test("a backend ended from outside says why to the call it was on, and to the first call its next one answers", async () => {
    const held: AgentBrowser[] = [];
    const support: BackendSupport = {
        hold: (browser) => {
            held.push(browser);
            return () => undefined;
        },
        standing: async () => true,
    };
    const harness = await startRouter("web", support);
    await handshake(harness);
    const call = (id: number, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> =>
        rpc(harness.router, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    await call(80, "browser_probe", {});
    expect(held[0]?.conversationId).toBe("conversation-1");
    // Never answered by the stand-in, as a page that never settles would not be.
    const hanging = call(81, "browser_wait_for", { text: "Hang" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // In use for as long as a call is out, however long that is.
    expect(held[0]?.idleMs()).toBeUndefined();
    await held[0]?.end("its owner took it");
    // Resolved once the process is gone, which is what lets another browser onto the profile.
    expect(await exists(harness.markers["web"] as string)).toBe(false);
    expect(JSON.stringify(await hanging)).toContain("closed because its owner took it");

    harness.refusals.set("web", "web is open in a login window");
    expect(JSON.stringify(await call(82, "browser_probe", {}))).toContain("open in a login window");
    harness.refusals.clear();
    // SAFETY: a tools/call answer the router relays carries the backend's ToolResult.
    const textsOf = (answer: Record<string, unknown>): string[] => (answer["result"] as ToolResult).content.map((block) => block.text);
    expect(textsOf(await call(83, "browser_probe", {}))).toEqual([expect.stringContaining("echo:"), expect.stringContaining("its owner took it. This is a new one")]);
    expect(textsOf(await call(84, "browser_probe", {}))).toEqual([expect.stringContaining("echo:")]);
    // Told once, as it ended; the call cut off by that is no browsing, which would record whoever has the window next.
    expect(harness.recording).toEqual(["browsed web", "left web", "browsed web", "browsed web"]);
});

// Both open the turn's one DevTools port for the owner: started beside the last, the next would come up without it.
test("a call right after its browser was ended waits for that one to be gone before opening another", async () => {
    const held: AgentBrowser[] = [];
    const seen: string[] = [];
    const support: BackendSupport = {
        hold: (browser) => {
            held.push(browser);
            seen.push("opened");
            return () => seen.push("gone");
        },
        standing: async () => true,
    };
    const harness = await startRouter("web", support);
    await handshake(harness);
    const probe = (id: number): Promise<Record<string, unknown>> =>
        rpc(harness.router, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "browser_probe", arguments: {} } });
    await probe(90);
    const ending = held[0]?.end("a person closed its window");
    const next = await probe(91);
    await ending;
    expect(seen).toEqual(["opened", "gone", "opened"]);
    expect(JSON.stringify(next)).toContain("a person closed its window. This is a new one");
});

test("a file:// navigation is refused with the way to serve it, before any backend is started", async () => {
    const harness = await startRouter("web");
    await handshake(harness);
    const answer = await rpc(harness.router, {
        jsonrpc: "2.0",
        id: 70,
        method: "tools/call",
        params: { name: "browser_navigate", arguments: { url: "file:///work/game/index.html" } },
    });
    // SAFETY: a refusal is a ToolResult the router builds.
    const result = answer["result"] as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("python3 -m http.server");
    expect(harness.prepares).toEqual([]);
});
