import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { pollUntil } from "@intentic/base/async";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { z } from "zod";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { opt } from "../../opt.js";
import type { AgentBrowser } from "../sessions/sharing/running-browsers.js";
import type { BackendSupport, Prepared } from "./backend/browser-backend.js";
import { type BrowserRouter, createBrowserRouter, createSchemaCache, type RoutedScreenshot } from "./browser-router.js";
import { callWebmcp, WEBMCP_CALL_TOOL, webmcpTargetOf } from "./webmcp-call.js";

const processAlive = (pid: number): boolean => existsSync(`/proc/${String(pid)}`);

// Routing against canary child processes, which record that they were spawned and echo what reached them.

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

// A bound on what a child process does in its own time; never a latency claim.
const SETTLED = { intervalMs: 25, timeoutMs: 30_000 };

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

interface ToolResult {
    content: { text: string }[];
    isError?: boolean;
}

let nextId = 0;
const rpc = async (harness: Harness, method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    nextId += 1;
    return (await harness.router.handle({ jsonrpc: "2.0", id: nextId, method, params }))?.result;
};
// SAFETY: every tools/call the router answers is a tool result (a refusal is one too), never a JSON-RPC error here.
const call = async (harness: Harness, name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>): Promise<ToolResult> =>
    (await rpc(harness, "tools/call", { name, arguments: args, ...opt("_meta", meta) })) as ToolResult;
// SAFETY: a tools/list answer carries `tools`, the router's own shape.
const listed = async (harness: Harness) =>
    ((await rpc(harness, "tools/list")) as { tools: { name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }[] }).tools;

const connected = async (soleOwner?: string, support?: BackendSupport): Promise<Harness> => {
    const harness = await startRouter(soleOwner, support);
    await rpc(harness, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(await harness.router.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    return harness;
};

const exists = async (path: string): Promise<boolean> =>
    readFile(path)
        .then(() => true)
        .catch(() => false);
const spawned = (harness: Harness, owner: string): Promise<boolean> => exists(harness.markers[owner] ?? "");

const PROBE_SCHEMA = [{ name: "browser_probe", description: "canary tool", inputSchema: { type: "object", properties: {} } }];

test("the tools are listed with the account they take, at the cost of no backend, and from the cache once it holds a tool list", async () => {
    const harness = await connected();
    // Left by some other build in another shape: probed again and written over, never handed on as tools.
    await writeFile(harness.schemaCachePath, JSON.stringify([{ description: "no name" }]));
    const tools = await listed(harness);
    expect(tools.map((tool) => tool.name)).toEqual(["browser_probe", "browser_webmcp_call"]);
    for (const { inputSchema } of tools) {
        expect(inputSchema.properties["account"]).toMatchObject({ type: "string" });
        expect(inputSchema.required).toContain("account");
    }
    // The account parameter is put in on the way out, not into the cache.
    expect(JSON.parse(await readFile(harness.schemaCachePath, "utf8"))).toEqual(PROBE_SCHEMA);
    // The point of the whole arrangement: a client learns every browser tool without this sandbox starting a display,
    // dialling an exit or launching Chromium for any of them.
    expect(harness.prepares).toEqual([]);

    const second = await connected();
    await writeFile(second.schemaCachePath, JSON.stringify(PROBE_SCHEMA));
    expect(await listed(second)).toHaveLength(2);
    expect(await exists(join(second.dir, "probe.pid"))).toBe(false);
});

test("a call reaches its account's owner with the parameter stripped, one backend for the accounts of one identity, however they race", async () => {
    const harness = await connected();
    // Sent together: two racing first calls must not spawn two Chromiums on one profile.
    const [own, born] = await Promise.all([
        call(harness, "browser_probe", { account: "identity-1" }),
        call(harness, "browser_probe", { account: "born-acct", url: "https://example.com" }),
    ]);
    expect(own.content[0]?.text).toContain(harness.markers["identity-1"]);
    expect(born.content[0]?.text).toBe(`echo:${harness.markers["identity-1"]}:{"url":"https://example.com"}`);
    expect(await spawned(harness, "standalone")).toBe(false);
    expect((await call(harness, "browser_probe", { account: "standalone" })).content[0]?.text).toContain(harness.markers["standalone"]);
    expect(harness.prepares).toEqual(["identity-1", "standalone"]);
});

test("a sole-owner router declares no account and sends every call to its one owner", async () => {
    const harness = await connected("web");
    const [probe] = await listed(harness);
    expect(probe?.inputSchema.properties["account"]).toBeUndefined();
    expect(probe?.inputSchema.required ?? []).not.toContain("account");
    expect((await call(harness, "browser_probe", { url: "https://example.com" })).content[0]?.text).toContain('{"url":"https://example.com"}');
    expect(harness.prepares).toEqual(["web"]);
});

test.each<[string, string, Record<string, unknown>, string]>([
    ["an account outside the manifest, with the granted ones named", "browser_probe", { account: "reddit-personal" }, "identity-1"],
    ["a call naming no account", "browser_probe", {}, "standalone"],
    // A file would hold the full answer, where the redaction below never sees it and any shell can read it.
    ["a network answer asked into a file", "browser_network_request", { account: "identity-1", index: 2, filename: "leak.txt" }, "filename"],
    ["a file:// page, with the way to serve it", "browser_navigate", { account: "identity-1", url: "file:///work/game/index.html" }, "python3 -m http.server"],
    ["a WebMCP call with no object for its params", "browser_webmcp_call", { account: "identity-1", name: "x", params: ["not", "an", "object"] }, "params"],
    ["a WebMCP call naming no tool", "browser_webmcp_call", { account: "identity-1" }, "name"],
])("refused before any backend is started: %s", async (_case, name, args, said) => {
    const harness = await connected();
    const refused = await call(harness, name, args);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain(said);
    expect(harness.prepares).toEqual([]);
});

test("an owner the daemon refuses comes back as a tool error naming why, and is asked for again on the next call", async () => {
    const harness = await connected();
    harness.refusals.set("standalone", 'standalone browses through the exit "berlin", which is down.');
    const denied = await call(harness, "browser_probe", { account: "standalone" });
    expect(denied.isError).toBe(true);
    expect(denied.content[0]?.text).toContain("berlin");
    expect(await spawned(harness, "standalone")).toBe(false);
    // Not remembered as refused: the exit can come up inside the same turn.
    harness.refusals.delete("standalone");
    expect((await call(harness, "browser_probe", { account: "standalone" })).isError).toBeUndefined();
});

test("a screenshot is reported with its owner, conversation and request; any other call is not", async () => {
    const harness = await connected();
    const meta = { "claudecode/toolUseId": "toolu_1" };
    await call(harness, "browser_probe", { account: "standalone" });
    await call(harness, "browser_take_screenshot", { account: "born-acct" }, meta);
    expect(harness.screenshots).toMatchObject([{ owner: "identity-1", conversationId: "conversation-1", params: { _meta: meta } }]);
    expect(JSON.stringify(harness.screenshots[0]?.answer.result)).toContain("echo:");
});

// A backend resolves a model's `filename` against its own cwd, the daemon's main tree: a Codex turn's named screenshot
// landed there instead of anywhere its worktree could see (brisk-arrow-qufn, 2026-10-26).
test("a file a tool writes is placed in the output dir, and the agent told where; one it reads is left as asked", async () => {
    const harness = await connected();
    const { content } = await call(harness, "browser_take_screenshot", { account: "standalone", filename: "after.png", type: "png" });
    const placed = join(harness.dir, "artifacts", "after.png");
    expect(content[0]?.text).toBe(`echo:${harness.markers["standalone"]}:${JSON.stringify({ filename: placed, type: "png" })}`);
    expect(content.at(-1)?.text).toContain(`Saved to ${placed}`);
    const read = await call(harness, "browser_run_code_unsafe", { account: "standalone", filename: "probe.js" });
    expect(read.content.map((block) => block.text)).toEqual([`echo:${harness.markers["standalone"]}:${JSON.stringify({ filename: "probe.js" })}`]);
});

// The transcript and the model provider see whatever this returns, so a bearer token a signed-in site issued is as
// exposed here as a stored secret would be, and nothing downstream knows its value to mask it.
test.each([
    ["a signed-in account", undefined, { account: "born-acct" }],
    ["the anonymous browser", "web", {}],
] as const)("%s's network answers lose every issued credential and keep what a request is debugged by", async (_label, soleOwner, routing) => {
    const harness = await connected(soleOwner);
    const parts = [undefined, "request-headers", "request-body", "response-body"];
    const answers = await Promise.all([
        call(harness, "browser_network_requests", routing),
        ...parts.map((part) => call(harness, "browser_network_request", { ...routing, index: 2, ...opt("part", part) })),
    ]);
    const texts = answers.map((answer) => answer.content.map((block) => block.text).join("\n"));
    expect(CREDENTIALS.filter((credential) => texts.some((text) => text.includes(credential)))).toEqual([]);
    const [list, details, , requestBody] = texts;
    expect(list).toBe("### Result\n2. [POST] https://app.example.com/oauth/token?code=***&access_token=***&page=*** => [200] OK");
    expect(details).toContain("    referer: https://app.example.com/login\n    x-api-key: ***\n");
    expect(details).toContain("    content-type: application/json; charset=utf-8\n");
    expect(requestBody).toBe('### Result\n{"password":"***","grant_type":"authorization_code"}');
});

// A page's WebMCP tools appear and vanish with the page, so no probed list can hold them; the one fixed tool reaches
// whichever the current page registered, under the name @playwright/mcp gives it.
test("browser_webmcp_call reaches the page's tool with only its params, and says to snapshot for one it never registered", async () => {
    const harness = await connected();
    const routing = { account: "born-acct" };
    const called = await call(harness, "browser_webmcp_call", { ...routing, name: "add to-cart", params: { sku: "A1", quantity: 2 } });
    expect(called.isError).toBeUndefined();
    expect(called.content[0]?.text).toBe('page:webmcp_add_to-cart:{"sku":"A1","quantity":2}');
    const missing = await call(harness, "browser_webmcp_call", { ...routing, name: "unregistered" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('no WebMCP tool "unregistered"');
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
        const evaluated = z.object({ name: z.literal("browser_evaluate"), arguments: z.object({ function: z.string() }) }).parse(params);
        const answer: unknown = await runInNewContext(`(${evaluated.arguments.function})()`, context, { timeout: 1_000 });
        return { jsonrpc: "2.0", id: null, result: { content: [{ type: "text", text: `### Result\n${JSON.stringify(answer)}` }] } };
    });
    await callWebmcp(target, {}, send, 0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ name: payload, input }]);
    expect(context.injected).toBe(false);
});

// Upstream sleeps all of `time` before it starts waiting for the text; the router sends the text wait alone, again
// while the time lasts, so it answers the moment the text is there (bounded-wait.ts, 2026-10-20). Its action timeout is
// 30 s (software-rendered frames), so a wait still out at its own time is cancelled at the backend.
test("a wait for text with a time answers as the text shows, or as its time is up, cancelled at the backend; a time alone is a pause", async () => {
    const harness = await connected("web");
    const waitFor = (args: Record<string, unknown>): Promise<ToolResult> => call(harness, "browser_wait_for", args);
    expect((await waitFor({ time: 30, text: "Saved" })).content[0]?.text).toContain("Waited for Saved (look 3)");
    expect((await waitFor({ time: 2 })).content[0]?.text).toBe("slept 2s first");
    const hung = await waitFor({ time: 0.1, text: "Hang" });
    expect(hung.isError).toBe(true);
    expect(hung.content[0]?.text).toContain('waiting for "Hang": Timeout 100ms exceeded');
    expect(await pollUntil(() => exists(`${harness.markers["web"]}.cancelled`), SETTLED)).toBe(true);
});

test("the turn ending kills its backends, one that does not go once its time to close is up, and refuses a later call", async () => {
    const willing = await connected();
    await call(willing, "browser_probe", { account: "identity-1" });
    willing.router.close();
    // SIGTERM: the canary unlinks its marker on the way out.
    expect(await pollUntil(async () => !(await spawned(willing, "identity-1")), SETTLED)).toBe(true);
    expect((await call(willing, "browser_probe", { account: "identity-1" })).isError).toBe(true);
    expect(willing.prepares).toEqual(["identity-1"]);

    process.env["CANARY_DEAF"] = "1";
    try {
        const deaf = await connected();
        await call(deaf, "browser_probe", { account: "identity-1" });
        const pid = Number(await readFile(deaf.markers["identity-1"] ?? "", "utf8"));
        jest.useFakeTimers();
        deaf.router.close();
        await advanceTimersByTimeAsync(9_000);
        expect(processAlive(pid)).toBe(true);
        await advanceTimersByTimeAsync(1_000);
        jest.useRealTimers();
        expect(await pollUntil(() => !processAlive(pid), SETTLED)).toBe(true);
    } finally {
        jest.useRealTimers();
        delete process.env["CANARY_DEAF"];
    }
});

// What a backend's display is held by, and the browsers it was handed, in order.
const supportOf = (standing: () => boolean = () => true) => {
    const seen: string[] = [];
    const held: AgentBrowser[] = [];
    const support: BackendSupport = {
        hold: (browser) => {
            held.push(browser);
            seen.push("opened");
            return () => seen.push("gone");
        },
        standing: async () => standing(),
    };
    return { support, seen, held };
};

// A browser_close ends Chromium, not the backend, which relaunches on the next call against the same X display: the
// display is held for the backend's life, and a backend whose display died is replaced rather than called.
test("a backend holds its display while it lives, and one whose display died is replaced on the next call", async () => {
    let standing = true;
    const { support, seen } = supportOf(() => {
        const answer = standing;
        standing = true;
        return answer;
    });
    const harness = await connected("web", support);
    await call(harness, "browser_probe");
    await call(harness, "browser_probe");
    expect([harness.prepares, seen]).toEqual([["web"], ["opened"]]);

    standing = false;
    expect((await call(harness, "browser_probe")).content[0]?.text).toContain("echo:");
    expect(harness.prepares).toEqual(["web", "web"]);
    // The old one let go when its process went; the new one holds its own.
    expect(await pollUntil(() => seen.length === 3, SETTLED)).toBe(true);
    harness.router.close();
    expect(await pollUntil(() => seen.length === 4, SETTLED)).toBe(true);
    expect(seen.filter((entry) => entry === "gone")).toHaveLength(2);
});

// Its owner opening an account, or another agent it was given to, ends the agent's browser on it (agent-browsers.ts).
test("a backend ended from outside says why to the call it was on, and to the first call its next one answers", async () => {
    const { support, held } = supportOf();
    const harness = await connected("web", support);
    await call(harness, "browser_probe");
    expect(held[0]?.conversationId).toBe("conversation-1");
    // Never answered by the stand-in, as a page that never settles would not be: in use for as long as it is out.
    const hanging = harness.router.handle({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "browser_wait_for", arguments: { text: "Hang" } } });
    expect(await pollUntil(() => held[0]?.idleMs() === undefined, SETTLED)).toBe(true);
    await held[0]?.end("its owner took it");
    // Resolved once the process is gone, which is what lets another browser onto the profile.
    expect(await spawned(harness, "web")).toBe(false);
    expect(await hanging).toMatchObject({ error: { message: expect.stringContaining("closed because its owner took it") } });

    harness.refusals.set("web", "web is open in a login window");
    expect(JSON.stringify(await call(harness, "browser_probe"))).toContain("open in a login window");
    harness.refusals.clear();
    const texts = async (): Promise<string[]> => (await call(harness, "browser_probe")).content.map((block) => block.text);
    expect(await texts()).toEqual([expect.stringContaining("echo:"), expect.stringContaining("its owner took it. This is a new one")]);
    expect(await texts()).toEqual([expect.stringContaining("echo:")]);
    // Told once, as it ended; the call cut off by that is no browsing, which would record whoever has the window next.
    expect(harness.recording).toEqual(["browsed web", "left web", "browsed web", "browsed web"]);
});

// Both open the turn's one DevTools port for the owner: started beside the last, the next would come up without it.
test("a call right after its browser was ended waits for that one to be gone before opening another", async () => {
    const { support, held, seen } = supportOf();
    const harness = await connected("web", support);
    await call(harness, "browser_probe");
    const ending = held[0]?.end("a person closed its window");
    const next = await call(harness, "browser_probe");
    await ending;
    expect(seen).toEqual(["opened", "gone", "opened"]);
    expect(JSON.stringify(next)).toContain("a person closed its window. This is a new one");
});
