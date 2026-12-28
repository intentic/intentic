import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../../app.js";
import type { Services } from "../../composition.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { workspaceExtensionsRoot } from "../../capabilities/extension-dirs.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { approveExtension } from "../../capabilities/extension-inventory/extension-approvals.js";
import { BACKEND_CONFIG_ENV } from "./backend-host-config.js";
import { createExtensionBackend, type ExtensionBackend } from "./backend-supervisor.js";
import { extensionMcpToolsOf } from "./extension-mcp.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { performApprovedAction, publishApprovedPost } from "../../approvals/approval-performers.js";

// Extension backend system end-to-end against a real spawned host process (supervisor, /x proxy, containment rules).
// Slow (node spawn + health poll), so one host answers as much as it can: it catches seams the unit tests fake, and a
// host that hangs or dies is backend-supervisor.integration.test.ts's.

const started: ExtensionBackend[] = [];
afterEach(() => {
    for (const backend of started.splice(0)) {
        backend.stop();
    }
});

// Backend-only extension: no build step or imports, so the bundle stands alone as written.
const echoServer = `export const activateServer = (api, context) => {
    api.routes.mount(async (request) => {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/ping") {
            return Response.json(
                { pong: true, extension: context.extensionId, q: url.searchParams.get("q") },
                {
                    headers: {
                        connection: "keep-alive, x-backend-hop",
                        "keep-alive": "timeout=5",
                        "x-backend-hop": "one connection only",
                        "x-backend-answer": "preserved",
                    },
                },
            );
        }
        if (request.method === "GET" && url.pathname === "/inherited") {
            return Response.json(Object.keys(process.env));
        }
        if (request.method === "POST" && url.pathname === "/echo") {
            return Response.json({ echoed: await request.text() });
        }
        return undefined;
    });
};
`;

// Each root keeps the owner's approvals beside it, so one test's yes is never another's.
const historyOf = (root: string): string => `${root}-history`;

// Written and approved, as the owner's own extension would be, unless the test is about one nobody approved.
const writeExtension = async (root: string, name: string, server: string, approved = true, contributes?: Record<string, unknown>): Promise<void> => {
    const dir = join(workspaceExtensionsRoot(root), name);
    const manifest = {
        publisher: "acme",
        name,
        version: "1.0.0",
        engines: { intentic: "^2.1.0" },
        server: "server.js",
        ...(contributes === undefined ? {} : { contributes }),
    };
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "server.js"), server);
    if (approved) {
        await approveExtension(historyOf(root), `acme.${name}`, ExtensionManifestSchema.parse(manifest));
    }
};

// Wires the real supervisor into the route harness's services through a holder, resolving their circular construction.
// extensionsDir is emptied so the repo's own first-party extensions stay out of the host under test.
const harness = (root: string, capabilities: readonly Capability[] = []): { svc: Services; backend: ExtensionBackend } => {
    const holder: { current?: Services } = {};
    const backend = createExtensionBackend(
        () => holder.current!,
        0,
        // the test host's forwarded lines are noise unless it fails
        { info: () => {}, warn: console.warn, error: console.error } as unknown as Services["logger"],
    );
    const svc = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, extensionsDir: "", historyRoot: historyOf(root) },
        capabilities: memoryCapabilitiesStore([...capabilities]),
        extensionBackend: backend,
    });
    holder.current = svc;
    started.push(backend);
    return { svc, backend };
};

const LEDGER_CARD = {
    id: "ledger",
    kind: "cli",
    catalog: { name: "Ledger", icon: "plug", description: "Ledger", category: "business" },
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { LEDGER_TOKEN: "${token}" },
    skill: "SKILL.md",
};

test("one host serves every approved backend under /x, each its own row: one nobody approved never loads, one that fails to start harms nobody", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-backend-"));
    await writeExtension(root, "echo", echoServer, true, { capabilities: [{ ...LEDGER_CARD, mcp: "tools/mcp" }] });
    await writeExtension(root, "stranger", echoServer, false);
    await writeExtension(root, "broken", `export const activateServer = () => { throw new Error("no config"); };\n`);
    const { svc, backend } = harness(root);
    await backend.start();
    expect(backend.status().state).toBe("running");
    expect(backend.statusOf("acme.echo")).toEqual({ id: "acme.echo", state: "running" });
    expect(backend.statusOf("acme.stranger")).toBeUndefined();
    expect(backend.statusOf("acme.broken")).toEqual({ id: "acme.broken", state: "error", detail: "no config" });

    const app = createApp(svc);
    const at = async (path: string, body?: string) =>
        await app.request(`http://sandbox.test/x/${path}`, body === undefined ? {} : { method: "POST", body });
    const ping = await at("acme.echo/ping?q=hello");
    expect(await ping.json()).toEqual({ pong: true, extension: "acme.echo", q: "hello" });
    // x-backend-hop is named in Connection (hop-by-hop); x-backend-answer is ordinary and must survive the same filter.
    expect(["connection", "keep-alive", "x-backend-hop", "x-backend-answer"].map((name) => ping.headers.get(name))).toEqual([null, null, null, "preserved"]);
    expect(await (await at("acme.echo/echo", "round trip")).json()).toEqual({ echoed: "round trip" });
    // What an extension starts inherits this, a game somebody downloaded included: every extension's token was in it.
    const inherited = await (await at("acme.echo/inherited")).json();
    expect(inherited).toContain("PATH");
    expect(inherited).not.toContain(BACKEND_CONFIG_ENV);
    for (const path of ["acme.echo/nowhere", "acme.nobody/ping", "acme.stranger/ping"]) {
        expect({ path, status: (await at(path)).status }).toEqual({ path, status: 404 });
    }
    const broken = await at("acme.broken/anything");
    expect([broken.status, await broken.json()]).toEqual([404, { error: expect.stringContaining("no config") }]);
    // Reached past the daemon's gate, without the host token.
    expect((await fetch(`http://127.0.0.1:${backend.proxyTarget()!.port}/x/acme.echo/ping`)).status).toBe(401);
    expect(await (await app.request("http://sandbox.test/extensions")).json()).toMatchObject({
        extensions: expect.arrayContaining([expect.objectContaining({ id: "acme.echo", backend: { state: "running" } })]),
    });

    // A card's MCP endpoint answers only through the daemon's MCP door, which checks the calling turn's lease: /x/* is
    // reachable with a panel's or a member's bearer, so it refuses that path however it is spelled, and nothing else.
    for (const path of ["acme.echo/tools/mcp/billing", "acme.echo/tools/mcp", "acme.echo//tools/%6Dcp/billing", "acme%2Eecho/tools/mcp/billing"]) {
        expect({ path, status: (await at(path, "{}")).status }).toEqual({ path, status: 403 });
    }
    // A sibling path that merely begins the same is the extension's own route, not its MCP endpoint.
    expect((await at("acme.echo/tools/mcpx")).status).toBe(404);

    // Comfortably more at once than the cap allows to be stalled: a panel that fans out its reads must not be shed for
    // being busy, which is what a plain concurrency limit here would do.
    const burst = await Promise.all(Array.from({ length: 24 }, async () => (await at("acme.echo/ping")).status));
    expect(new Set(burst)).toEqual(new Set([200]));

    backend.stop();
    const stopped = await at("acme.echo/ping");
    expect([stopped.status, await stopped.json()]).toEqual([503, expect.objectContaining({ error: expect.stringContaining("stopped") })]);
});

// A handler that never answers: the shape that took a hosted sandbox down, where every other route queued behind it.
const stallServer = `export const activateServer = (api) => {
    api.routes.mount(async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/hang") {
            await new Promise(() => {});
        }
        if (url.pathname === "/ping") {
            return Response.json({ ok: true });
        }
        return undefined;
    });
};
`;

test("a stalled extension is shed rather than queued, and the rest of the daemon keeps answering", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-backend-stall-"));
    await writeExtension(root, "stall", stallServer);
    await writeExtension(root, "echo", echoServer);
    const { svc, backend } = harness(root);
    await backend.start();
    const app = createApp(svc);

    // Saturates the cap without naming it: each probe that is not refused is itself one more request waiting on a first
    // byte, so this converges on the refusal instead of asserting a number this test would have to be told. It also
    // outlasts the grace a call gets before it counts as stalled, which is the whole reason a burst is not shed.
    const hanging: Promise<unknown>[] = [];
    let refused: Response | undefined;
    for (let attempt = 0; attempt < 60 && refused === undefined; attempt += 1) {
        const inFlight = Promise.resolve(app.request("http://sandbox.test/x/acme.stall/hang"));
        hanging.push(inFlight.catch(() => undefined));
        const settled = await Promise.race([inFlight, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))]);
        if (settled?.status === 503) {
            refused = settled;
        }
    }
    const notice = (await refused?.json()) as { error: string; extension: string; path: string } | undefined;
    expect(notice).toMatchObject({ extension: "acme.stall", path: "/x/acme.stall/hang" });
    expect(notice?.error).toContain("waiting seconds for a first byte");

    // The point of the cap: one wedged extension is one wedged extension, not a wedged sandbox.
    expect((await app.request("http://sandbox.test/health")).status).toBe(200);
    expect((await app.request("http://sandbox.test/x/acme.echo/ping")).status).toBe(200);
    // The budget belongs to the extension rather than the route: once spent, its healthy routes are shed with the rest.
    expect((await app.request("http://sandbox.test/x/acme.stall/ping")).status).toBe(503);

    backend.stop();
    await Promise.all(hanging);
});

// An extension that hands the host its tools: the card it was mounted for, the card's settings as the daemon holds them,
// the calling conversation, all given to the call; the transport and the handshake are the host's.
const toolsServer = `export const activateServer = (api) => {
    api.tools.serve((card) => card === undefined ? [] : [{
        name: "whoami",
        description: "Says which card it was handed.",
        inputSchema: { type: "object", properties: { x: { type: "string" } } },
        call: async (args, context) => card.id + ":" + card.config.token + ":" + args.x + ":" + context.conversationId,
    }]);
};
`;

test("an extension's tools reach a turn through the MCP door, served by the host with the card handed to them", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-backend-served-"));
    await writeExtension(root, "tooled", toolsServer, true, { capabilities: [LEDGER_CARD], tools: { perCard: "ledger" } });
    const books: Capability = { id: "books", kind: "cli", config: { provider: "ledger", token: "s3cret" } };
    const { svc, backend } = harness(root, [books]);
    await backend.start();
    expect(backend.statusOf("acme.tooled")).toEqual({ id: "acme.tooled", state: "running" });

    const [tool] = await extensionMcpToolsOf(svc, [books], svc.turnMounts.lease("conv-1"), undefined);
    expect(tool).toEqual({ name: "books", url: `http://127.0.0.1:${testConfig.sandbox.port}/mcp/books`, token: tool?.token });
    const app = createApp(svc);
    const rpc = async (body: unknown): Promise<unknown> =>
        (
            await app.request("http://sandbox.test/mcp/books", {
                method: "POST",
                headers: { authorization: `Bearer ${tool?.token ?? ""}`, "content-type": "application/json" },
                body: JSON.stringify(body),
            })
        ).json();

    expect(await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).toMatchObject({
        id: 1,
        result: { capabilities: { tools: {} }, serverInfo: { name: "books" } },
    });
    expect(await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: { tools: [{ name: "whoami", description: "Says which card it was handed.", inputSchema: { type: "object", properties: { x: { type: "string" } } } }] },
    });
    expect(await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "whoami", arguments: { x: "hi" } } })).toEqual({
        jsonrpc: "2.0",
        id: 3,
        result: { content: [{ type: "text", text: "books:s3cret:hi:conv-1" }] },
    });
    // The host's door onto the tools is not under /x, and /x is where a person's or a panel's bearer reaches.
    expect((await app.request("http://sandbox.test/x/acme.tooled/tools/acme.tooled", { method: "POST", body: "{}" })).status).toBe(404);
});

// A backend that can be let go of: it answers which build it is, records each deactivate in `marker`, and says it is
// degraded, as a backend short of something it relies on would.
const reloadableServer = (marker: string, build: string): string => `export const activateServer = (api) => {
    api.routes.mount(async (request) =>
        new URL(request.url).pathname === "/build" ? Response.json({ build: ${JSON.stringify(build)}, stateDir: api.stateDir }) : undefined,
    );
    return {
        deactivate: async () => {
            const { appendFile } = await import("node:fs/promises");
            await appendFile(${JSON.stringify(marker)}, "${build}\\n");
        },
        health: () => ({ state: "degraded", detail: "the upstream it relays is not answering" }),
    };
};
`;

// A converge touches the shared host only as far as what it would run changed: nothing, the one backend that can be let go
// of, or, for one that cannot, the whole host.
test("a converge that changes nothing leaves the host running, a backend that can deactivate is reloaded alone, and any other restarts it", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-backend-converge-"));
    const marker = join(root, "deactivated");
    const write = async (name: string, file: string, text: string): Promise<void> => await writeFile(join(workspaceExtensionsRoot(root), name, file), text);
    await writeExtension(root, "live", reloadableServer(marker, "one"));
    await writeExtension(root, "echo", echoServer);
    const { svc, backend } = harness(root);
    await backend.start();
    const app = createApp(svc);
    const build = async (): Promise<unknown> => await (await app.request("http://sandbox.test/x/acme.live/build")).json();
    const letGo = async (builds: string): Promise<void> => await waitFor(async () => expect(await readFile(marker, "utf8")).toBe(builds), SETTLES);
    expect(await build()).toEqual({ build: "one", stateDir: join(root, ".intentic/local/runtime/extensions/acme.live") });
    // What a backend says of itself reaches its row.
    await waitFor(
        async () =>
            expect(await (await app.request("http://sandbox.test/extensions")).json()).toMatchObject({
                extensions: expect.arrayContaining([
                    expect.objectContaining({ id: "acme.live", backend: { state: "degraded", detail: "the upstream it relays is not answering" } }),
                ]),
            }),
        SETTLES,
    );

    const first = backend.proxyTarget();
    await write("echo", "README.md", "notes beside the bundle");
    await backend.start();
    expect(backend.proxyTarget()).toEqual(first);

    await write("live", "server.js", reloadableServer(marker, "two"));
    await backend.start();
    expect(backend.proxyTarget()).toEqual(first);
    expect(await build()).toMatchObject({ build: "two" });
    expect(await readFile(marker, "utf8")).toBe("one\n");

    await write("echo", "server.js", `${echoServer}\n// a new build\n`);
    await backend.start();
    const second = backend.proxyTarget();
    expect(second?.hostToken).not.toBe(first?.hostToken);
    expect(await build()).toMatchObject({ build: "two" });
    // The host going lets its backends deactivate first, whether it is replaced or stopped.
    await letGo("one\ntwo\n");
    backend.stop();
    await letGo("one\ntwo\ntwo\n");
});

// `actions` are what the extension declares, `items` the owner's answers for them.
const answering = (extension: string, actions: readonly string[], items: Readonly<Record<string, GuardrailRule>>): Pick<Services, "guardrails" | "outwardActions"> => ({
    guardrails: guardrailsAt({ items: Object.fromEntries(Object.entries(items).map(([item, rule]) => [`outward.actions:${item}`, rule])) }),
    outwardActions: async () => ({ offered: actions.map((key) => ({ key, extension })), commands: [] }),
});

// An extension that carries out approved actions itself: it answers with exactly what the daemon handed it, so the test
// sees what crossed the door; an item it was told to fail throws, as a handler that broke mid-act would.
const performerServer = `export const activateServer = (api) => {
    api.approvals.perform(async (action) => {
        if (action.summary === "throw") {
            throw new Error("the office connection dropped mid-act");
        }
        return { outcome: "done", result: JSON.stringify(action) };
    });
    api.approvals.publish(async (post) => ({ outcome: "done", result: JSON.stringify(post) }));
};
`;

test("an approved action, or post, reaches its extension's backend only through the host's door, with the yes and the owner's guardrails", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-backend-performer-"));
    await writeExtension(root, "performer", performerServer);
    await writeExtension(root, "echo", echoServer);
    const { svc, backend } = harness(root);
    const guarded = { ...svc, ...answering("acme.performer", ["ezdrp.document.register-incoming", "ezdrp.case.attach-draft"], { "ezdrp.case.attach-draft": "never" }) };
    await backend.start();
    const item = {
        id: "e-urzad-1",
        kind: "action" as const,
        summary: "EZD RP: register incoming mail",
        details: "Registers the letter.",
        instructions: "Nothing for a turn to run.",
        performer: { extension: "acme.performer", digest: "a".repeat(64) },
        status: "running" as const,
    };
    const yes = { approver: "urzednik@example.gov.pl", approvedAt: 1_760_000_000_000 };

    const done = await performApprovedAction(guarded, item, yes);
    expect(done.outcome).toBe("done");
    expect(JSON.parse(done.outcome === "done" ? done.result : "{}")).toEqual({
        id: "e-urzad-1",
        digest: "a".repeat(64),
        summary: "EZD RP: register incoming mail",
        details: "Registers the letter.",
        approver: "urzednik@example.gov.pl",
        approvedAt: 1_760_000_000_000,
        actionRules: { "ezdrp.document.register-incoming": "allow", "ezdrp.case.attach-draft": "deny" },
    });

    // The yes was for an act the owner has since set to never: refused before the extension hears of it. An item filed
    // before it named its action goes on, and its extension reads the answers it was handed.
    const named = { ...item, performer: { ...item.performer, action: "ezdrp.case.attach-draft" } };
    expect(await performApprovedAction(guarded, named, yes)).toEqual({ outcome: "refused", error: "the owner's guardrails refuse ezdrp.case.attach-draft now" });

    // An extension that carries out nothing refuses before any code of its runs; one that throws mid-act is uncertain.
    expect(await performApprovedAction(guarded, { ...item, performer: { extension: "acme.echo", digest: "a".repeat(64) } }, yes)).toEqual({
        outcome: "refused",
        error: `the extension's backend did not take it (HTTP 404: {"error":"the \\"acme.echo\\" backend carries out no approved actions"})`,
    });
    expect(await performApprovedAction(guarded, { ...item, summary: "throw" }, yes)).toEqual({
        outcome: "uncertain",
        error: `the extension's backend failed while carrying it out (HTTP 500: {"error":"the office connection dropped mid-act"})`,
    });
    expect(await performApprovedAction(guarded, { ...item, performer: { extension: "acme.nobody", digest: "a".repeat(64) } }, yes)).toEqual({
        outcome: "refused",
        error: `no enabled extension "acme.nobody" with a backend carries this out`,
    });

    // No person's, panel's or agent's route reaches the door: not under /x, and not on the host without its token.
    const app = createApp(svc);
    expect((await app.request("http://sandbox.test/x/acme.performer/approvals/acme.performer", { method: "POST", body: "{}" })).status).toBe(404);
    const target = backend.proxyTarget();
    expect((await fetch(`http://127.0.0.1:${target!.port}/approvals/acme.performer`, { method: "POST", body: JSON.stringify({ action: item }) })).status).toBe(401);

    // A post goes to the backend that publishes its platform, through the same door.
    const publishing = { ...svc, ...answering("acme.performer", ["discord.message.send"], {}) };
    const post = { id: "launch", kind: "post" as const, platform: "Discord", content: "v2 is out", target: "123456789", status: "running" as const };
    const published = await publishApprovedPost(publishing, "acme.performer", post, yes);
    expect(published.outcome).toBe("done");
    expect(JSON.parse(published.outcome === "done" ? published.result : "{}")).toEqual({
        id: "launch",
        platform: "discord",
        content: "v2 is out",
        target: "123456789",
        approver: "urzednik@example.gov.pl",
        approvedAt: 1_760_000_000_000,
        actionRules: { "discord.message.send": "allow" },
    });
    // Set to never after the yes: the backend is told, and publishes nothing under it (its own suite, publish.test.ts).
    const never = await publishApprovedPost({ ...svc, ...answering("acme.performer", ["discord.message.send"], { "discord.*": "never" }) }, "acme.performer", post, yes);
    expect(JSON.parse(never.outcome === "done" ? never.result : "{}")).toMatchObject({ actionRules: { "discord.message.send": "deny" } });
    // A backend that publishes nothing refuses before any code of its runs.
    expect(await publishApprovedPost(publishing, "acme.echo", post, yes)).toEqual({
        outcome: "refused",
        error: `the extension's backend did not take it (HTTP 404: {"error":"the \\"acme.echo\\" backend publishes no approved posts"})`,
    });
});
