import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentOrigin } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { chatVisitor } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { LISTENER_DISPATCH_KEY_HEADER, type ListenerDispatchFrame } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { Hono } from "hono";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { sqliteTurnJournal } from "../../store/journals/turn-journal.js";
import { conversationsDbPath, openConversationsDb } from "../../store/conversations-db.js";
import { fileHeldWakesStore } from "../../automations/held-wakes-store.js";
import { fileAutomationsStore } from "../../automations/automations-store.js";
import { fileSendersStore } from "../../automations/senders-store.js";
import { fileCapabilitiesStore } from "../../capabilities/capabilities-store.js";
import { automationConfig } from "../../harness/route-stores.testing.js";
import type { Services } from "../../composition.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { fileThreadSessionsStore } from "../../sessions/thread-sessions.js";
import { unstubbed } from "@intentic/testing";
import { HELD_NOTICE, PAYLOAD_MAX } from "../../automations/fire/run-fire.js";
import { listenerStateOf } from "./listener-state.js";
import { listenerStatus } from "../../capabilities/status/listener-status.js";
import { createListenerRoutes } from "./listener.routes.js";
import { owedReplies } from "./listener-outbox.js";
import { listenerInboxRows } from "../../automations/durable/inbox-store.js";
import type { TurnStarter } from "../../seams/turn-starter.js";
import { drivenBy } from "../../seams/turn-starter.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { ExtensionGrant } from "../../auth/grants.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { memoryBlocks } from "../../blocks/blocks-slice.testing.js";

// The per-extension tokens the fake backend resolves: the shipped discord extension's own gateway, the slack one, and a
// stranger naming discord as its listener without contributing the discord card.
const GRANTS: Readonly<Record<string, ExtensionGrant>> = {
    "discord-token": { id: "intentic.discord", permissions: [], listener: "discord" },
    "slack-token": { id: "intentic.slack", permissions: [], listener: "slack" },
    "impostor-token": { id: "evil.discord-lookalike", permissions: ["GET /listeners/*/state"], listener: "discord" },
    "plain-token": { id: "acme.tool", permissions: ["GET /listeners/*/state", "POST /listeners/*/dispatch"] },
    // The visitor-chat extension, whose `webchat` listener strangers reach (installed, not in the image).
    "visitor-chat-token": { id: "intentic.visitor-chat", permissions: ["GET /automations", "POST /listeners/webchat/identity"], listener: "webchat" },
};

// The listener routes touch automations/heldWakes/capabilities/activity/workspace/logger; `unstubbed` keeps the
// fake that small. The dispatch route drives fireAutomation, so heldWakes + a payload-guard-free automation are enough.
// The shipped _extensions tree (testConfig) is what says which extension contributes the discord card.
const fakeServices = (config = testConfig): Services => {
    const root = mkdtempSync(join(tmpdir(), "listen-route-"));
    return unstubbed<Services>("services", {
        // Heard by nobody: what reacts to a wake's settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
        // Real actors under a wake's detached run (turn-runs.ts): the archived check, and the run it holds while live.
        // The record beside them is read for a pick standing on the conversation (standing-pick.ts).
        ...memoryFleet(),
        config,
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", { verifyExtensionToken: (presented) => GRANTS[presented] }),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        guardrails: guardrailsAt(),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        blocks: memoryBlocks(),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", { notifyIfAway: async () => ({ delivered: 0, failed: 0 }) }),
        capabilities: fileCapabilitiesStore(join(root, "capabilities.json")),
        threadSessions: fileThreadSessionsStore(join(root, "thread-sessions.json"), () => false),
        senders: fileSendersStore(join(root, "senders.json")),
        turnJournal: sqliteTurnJournal(openConversationsDb(conversationsDbPath(root))),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [], append: async () => {} }),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
    });
};

const fakeWake = (prompts: string[], events: AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* (input) {
        prompts.push(input.prompt);
        yield* events;
    };

const listenerAutomation = (id: string, extra: Partial<Automation> = {}): Automation =>
    automationConfig(id, { trigger: { kind: "listener", provider: "discord" }, ...extra });

const message = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    provider: "discord",
    type: "message",
    id: "m1",
    channelId: "c1",
    author: { id: "u1", name: "alice" },
    content: "hi",
    timestamp: "2026-07-03T00:00:00.000Z",
    ...over,
});

const appFor = (services: Services, wake: TurnStarter["stream"]): Hono => {
    const routes = createListenerRoutes(drivenBy(services, wake));
    return new Hono()
        .get("/listeners/:provider/state", routes.state)
        .post("/listeners/:provider/dispatch", routes.dispatch)
        .post("/listeners/:provider/failure", routes.failure)
        .post("/listeners/:provider/status", routes.status)
        .post("/listeners/:provider/owe", routes.owe)
        .post("/listeners/:provider/identity", routes.identity);
};

const postJson = (app: Hono, path: string, body: unknown, token = "discord-token") =>
    app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-extension": token },
        body: JSON.stringify(body),
    });

const getState = (app: Hono, provider: string, token?: string) =>
    app.request(`/listeners/${provider}/state`, { headers: token === undefined ? {} : { "x-intentic-extension": token } });

test("a gateway published before the extension-token rename keeps its provider-scoped access", async () => {
    const app = appFor(fakeServices(), fakeWake([]));
    const state = (token: string) => app.request("/listeners/discord/state", { headers: { "x-intentic-panel": token } });
    expect((await state("discord-token")).status).toBe(200);
    expect((await state("slack-token")).status).toBe(403);
    expect((await state("impostor-token")).status).toBe(403);
    expect((await state("panel-secret")).status).toBe(403);
});

test("a message whose provider is not the route's, or that is no message, is refused", async () => {
    const app = appFor(fakeServices(), fakeWake([]));
    expect((await postJson(app, "/listeners/discord/dispatch", message({ provider: "slack" }))).status).toBe(400);
    expect((await postJson(app, "/listeners/discord/dispatch", { nonsense: true })).status).toBe(400);
});

// A chunked body declares no length, so the old header check let it through to be read whole. This one never ends: only
// a read that counts what arrives can answer it, and it must stop pulling soon after the cap.
test("dispatch refuses an oversized chunked body with 413, reading little past the cap", async () => {
    const services = fakeServices();
    const prompts: string[] = [];
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            pulled += 4096;
            controller.enqueue(new Uint8Array(4096).fill(0x20));
        },
    });
    const res = await appFor(services, fakeWake(prompts)).request("/listeners/discord/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-extension": "discord-token" },
        body,
        // SAFETY: `duplex` is required by the runtime for a stream body but missing from the DOM RequestInit type.
        duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(PAYLOAD_MAX + 4 * 4096);
    expect(prompts).toEqual([]);
});

test("text a gateway could not post is kept in the outbox, for its own provider only", async () => {
    const services = fakeServices();
    const app = appFor(services, fakeWake([]));
    const body = { channelId: "c1", replies: [{ id: "u1", text: "the answer" }] };
    expect((await postJson(app, "/listeners/discord/owe", body, "slack-token")).status).toBe(403);
    expect((await postJson(app, "/listeners/discord/owe", { channelId: "c1", replies: [] })).status).toBe(400);
    expect(await owedReplies(services)).toEqual([]);
    expect((await postJson(app, "/listeners/discord/owe", body)).status).toBe(200);
    expect(await owedReplies(services)).toMatchObject([{ id: "u1", provider: "discord", channelId: "c1", text: "the answer" }]);
});

test("failure records an error run on the provider's listener automations", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("f-live"));
    const res = await postJson(appFor(services, fakeWake([])), "/listeners/discord/failure", { detail: "Discord rejected the bot token" });
    expect(res.status).toBe(200);
    expect((await services.automations.get("f-live"))?.runs[0]).toMatchObject({ outcome: "error", detail: "Discord rejected the bot token" });
});

test("status ingests the gateway snapshot for the activity probe to read, and refuses a malformed one", async () => {
    const services = fakeServices();
    const app = appFor(services, fakeWake([]));
    const snapshot = {
        connections: [{ capabilityId: "discord", provider: "discord", gateway: "ready" }],
        voice: { channelId: "c1", channelName: "General", startedAt: 1, participants: ["alice"] },
    };
    expect((await postJson(app, "/listeners/discord/status", snapshot)).status).toBe(200);
    expect(listenerStatus("discord", Date.now())).toMatchObject(snapshot);
    expect((await postJson(app, "/listeners/discord/status", { connections: "nope" })).status).toBe(400);
});

// /state hands back stored credentials and the other three fire or mark a provider's automations, so each answers only
// the extension that owns this provider's listener: no token, another provider's gateway, an extension with no listener
// at all (whatever its globs say), or an impostor declaring discord's listener while the shipped discord extension owns
// it, is refused before anything is read or written.
test("every listener route refuses a caller that is not this provider's own extension", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("rf-live"));
    await services.capabilities.upsert({ id: "discord", kind: "cli", config: { provider: "discord", botToken: "SECRET" } });
    const prompts: string[] = [];
    const app = appFor(services, fakeWake(prompts));
    for (const token of [undefined, "slack-token", "plain-token", "impostor-token", "intruder"]) {
        const state = await getState(app, "discord", token);
        expect(state.status).toBe(403);
        expect(await state.text()).not.toContain("SECRET");
        if (token !== undefined) {
            expect((await postJson(app, "/listeners/discord/dispatch", message({ id: `rf-${token}` }), token)).status).toBe(403);
            expect((await postJson(app, "/listeners/discord/failure", { detail: "x" }, token)).status).toBe(403);
            expect((await postJson(app, "/listeners/discord/status", { connections: [] }, token)).status).toBe(403);
        }
    }
    // A provider nothing declares is refused too, even to a real gateway.
    expect((await getState(app, "cloudflare", "discord-token")).status).toBe(403);
    expect(prompts).toEqual([]);
    expect((await services.automations.list()).find((automation) => automation.id === "rf-live")?.runs).toEqual([]);
});

// The gateway needs the bot token to connect, so /state hands it whole, but only for the cards the calling extension
// itself contributes: owning a provider's listener is not owning its cards either.
test("state answers the provider's enabled listener automations, and the connectors of cards its caller contributes, secrets included", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("st-live"));
    await services.automations.upsert(listenerAutomation("st-off", { enabled: false }));
    await services.automations.upsert(listenerAutomation("st-slack", { trigger: { kind: "listener", provider: "slack" } }));
    await services.automations.upsert(automationConfig("st-cron", { prompt: "p" }));
    const discord = { id: "discord", kind: "cli" as const, config: { provider: "discord", botToken: "SECRET" } };
    for (const capability of [discord, { id: "pg", kind: "cli" as const, config: { provider: "postgres", url: "u" } }, { id: "reddit", kind: "browser" as const, config: { platform: "reddit" } }]) {
        await services.capabilities.upsert(capability);
    }
    expect(await (await getState(appFor(services, fakeWake([])), "discord", "discord-token")).json()).toEqual({
        automations: [expect.objectContaining({ id: "st-live" })],
        connectors: [{ id: discord.id, config: discord.config }],
    });
    expect((await listenerStateOf(services, "discord", "evil.discord-lookalike")).connectors).toEqual([]);
});

// A streamed dispatch's frames, one per ndjson line.
const framesOf = async (res: Response): Promise<ListenerDispatchFrame[]> => {
    const lines = (await res.text()).trim().split("\n").filter(Boolean);
    // SAFETY: the dispatch route writes exactly one ListenerDispatchFrame per line (listener.routes.ts).
    return lines.map((line) => JSON.parse(line) as ListenerDispatchFrame);
};

// What a channel shows while its turn works: the conversation it opened, each step, the checklist, and the turn's own
// words only, a subagent's narration staying in the conversation.
test("dispatch?stream=1 frames the turn's progress and only the turn's own words", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("p-live"));
    const events: AgentEvent[] = [
        { kind: "tool_call", id: "t1", name: "Read", category: "read", status: "in_progress", target: "src/a.ts" },
        { kind: "tool_call_update", id: "t1", status: "completed" },
        { kind: "tool_call", id: "t2", name: "TodoWrite", category: "think", status: "completed" },
        { kind: "todos", items: [{ content: "Fix the guard", status: "in_progress" }] },
        { kind: "tool_call", id: "t3", name: "Grep", category: "search", status: "in_progress", target: "x", parentToolUseId: "sub" },
        { kind: "delta", text: "subagent narration", parentToolUseId: "sub" },
        { kind: "delta", text: "Fixed." },
        { kind: "done" },
    ];
    const prompts: string[] = [];
    const answered = await postJson(appFor(services, fakeWake(prompts, events)), "/listeners/discord/dispatch?stream=1", message({ id: "p1", mentioned: true }));
    expect(answered.headers.get("content-type")).toContain("application/x-ndjson");
    const frames = await framesOf(answered);
    expect(prompts[0]).toContain("wake:p-live");
    expect(frames.find((frame) => frame.opened !== undefined)?.opened?.conversationId).toEqual(expect.any(String));
    expect(frames).toContainEqual({ automationId: "p-live", step: { id: "t1", tool: "Read", kind: "read", status: "running", target: "src/a.ts" } });
    expect(frames).toContainEqual({ automationId: "p-live", step: { id: "t1", tool: "Read", kind: "read", status: "done", target: "src/a.ts" } });
    expect(frames).toContainEqual({ automationId: "p-live", plan: [{ text: "Fix the guard", status: "in_progress" }] });
    expect(frames).toContainEqual({ automationId: "p-live", delta: "Fixed." });
    // Neither the checklist's own tool nor anything inside a subagent reaches the channel.
    expect(JSON.stringify(frames)).not.toContain("TodoWrite");
    expect(JSON.stringify(frames)).not.toContain("subagent narration");
    expect(JSON.stringify(frames)).not.toContain('"t3"');
    expect(frames.at(-1)).toEqual({ automationId: "p-live", end: true });
});

test("a wake held for a person's approval tells the channel so, rather than going quiet", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("h-live", { requireApproval: true }));
    const prompts: string[] = [];
    const frames = await framesOf(await postJson(appFor(services, fakeWake(prompts)), "/listeners/discord/dispatch?stream=1", message({ id: "h1", mentioned: true })));
    // Which held wake it is and the conversation it runs in once let (2026-11-26), so the sender can link it now.
    const held = frames.find((frame) => frame.held !== undefined);
    expect(held).toEqual({ automationId: "h-live", held: HELD_NOTICE, heldWake: { id: expect.any(String), conversationId: expect.any(String) } });
    expect((await services.heldWakes.list()).map((wake) => [wake.id, wake.conversationId])).toEqual([[held?.heldWake?.id, held?.heldWake?.conversationId]]);
    expect(frames.at(-1)).toEqual({ automationId: "h-live", end: true });
    expect(prompts).toEqual([]);
});

test("a message naming its automation wakes that one alone, still held to its filters", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("intake-a"));
    await services.automations.upsert(listenerAutomation("intake-b"));
    const app = appFor(services, fakeWake([]));
    const named = await framesOf(await postJson(app, "/listeners/discord/dispatch?stream=1", message({ id: "n2", mentioned: true, automationId: "intake-b" })));
    expect([...new Set(named.map((frame) => frame.automationId))]).toEqual(["intake-b"]);
    // Naming an automation that is not on this source wakes nothing at all; naming none wakes every one that admits it.
    expect(await framesOf(await postJson(app, "/listeners/discord/dispatch?stream=1", message({ id: "n3", mentioned: true, automationId: "elsewhere" })))).toEqual([]);
    const everyone = await framesOf(await postJson(app, "/listeners/discord/dispatch?stream=1", message({ id: "n4", mentioned: true })));
    expect([...new Set(everyone.map((frame) => frame.automationId))].toSorted()).toEqual(["intake-a", "intake-b"]);
});

// Stop: who may stop a channel's turn is who the automation answers without the owner's release, on a conversation that
// came from that provider.
type Entry = NonNullable<ReturnType<Services["agents"]["entry"]>>;

const stopApp = (services: Services, origin: AgentOrigin | undefined, stopped: string[]): Hono => {
    const routes = createListenerRoutes(
        unstubbed<Services>("services", {
            ...services,
            agents: unstubbed<Services["agents"]>("agents", {
                // The stop route reads only the entry's identity.origin; anything else it touched would throw.
                entry: (id) =>
                    id === "conv-1" && origin !== undefined
                        ? unstubbed<Entry>("entry", { id, identity: unstubbed<Entry["identity"]>("identity", { origin }) })
                        : undefined,
            }),
            turns: unstubbed<Services["turns"]>("turns", {
                stop: async (target) => {
                    stopped.push(target.conversationId);
                    return { stopped: true };
                },
            }),
        }),
    );
    return new Hono().post("/listeners/:provider/stop", routes.stop);
};

test("stop lets a person the automation answers stop its turn, and refuses anyone it holds or ignores", async () => {
    const services = fakeServices();
    await services.automations.upsert(
        listenerAutomation("stop-live", { senders: { rules: [{ ids: ["u-mark"] }, { ids: ["u-guest"], requireApproval: true }], others: "ignore" } }),
    );
    const stopped: string[] = [];
    const app = stopApp(services, { automationId: "stop-live", provider: "discord", channelId: "c1", threadId: "t1" }, stopped);
    const asking = async (id: string) => (await postJson(app, "/listeners/discord/stop", { conversationId: "conv-1", author: { id, name: id } })).json();
    expect(await asking("u-guest")).toMatchObject({ stopped: false });
    expect(await asking("u-stranger")).toMatchObject({ stopped: false });
    expect(stopped).toEqual([]);
    expect(await asking("u-mark")).toEqual({ stopped: true });
    expect(stopped).toEqual(["conv-1"]);
});

test("stop refuses a conversation another provider's channel started, or none at all", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("stop-elsewhere"));
    const stopped: string[] = [];
    const slackOrigin = { automationId: "stop-elsewhere", provider: "slack", channelId: "c1" };
    const body = { conversationId: "conv-1", author: { id: "u1", name: "alice" } };
    expect(await (await postJson(stopApp(services, slackOrigin, stopped), "/listeners/discord/stop", body)).json()).toMatchObject({ stopped: false });
    expect(await (await postJson(stopApp(services, undefined, stopped), "/listeners/discord/stop", body)).json()).toMatchObject({ stopped: false });
    expect((await postJson(stopApp(services, undefined, stopped), "/listeners/discord/stop", { author: {} })).status).toBe(400);
    // Another provider's gateway cannot press Stop on discord's conversations at all.
    expect((await postJson(stopApp(services, undefined, stopped), "/listeners/discord/stop", body, "slack-token")).status).toBe(403);
    expect(stopped).toEqual([]);
});

// A gateway retries a message until the daemon admits it, naming it by one key: a retry whose first try was admitted
// (its answer lost on the way back) must not wake the automation a second time.
test("a dispatch retried under the same key is admitted once", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("k-once"));
    const prompts: string[] = [];
    const app = appFor(services, fakeWake(prompts));
    const retried = (key: string) =>
        app.request("/listeners/discord/dispatch", {
            method: "POST",
            headers: { "content-type": "application/json", "x-intentic-extension": "discord-token", [LISTENER_DISPATCH_KEY_HEADER]: key },
            body: JSON.stringify(message({ id: "k1", content: "only-once-please" })),
        });
    expect(await (await retried("key-1")).json()).toEqual({ ok: true });
    expect(await (await retried("key-1")).json()).toEqual({ ok: true });
    await waitFor(async () => expect((await services.automations.get("k-once"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts.join("\n").split("only-once-please")).toHaveLength(2);
});

// The stream's status is the gateway's word that the message is safe: it may stop keeping its own copy then.
test("a streamed dispatch answers only once the message is in the daemon's durable inbox", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("k-stream"));
    // The history volume is the shared test config's, so the message is told apart from other runs' by its own id.
    const id = `k2-${randomUUID()}`;
    const res = await postJson(appFor(services, fakeWake([])), "/listeners/discord/dispatch?stream=1", message({ id, mentioned: true }));
    expect(res.status).toBe(200);
    // Still inside the debounce: nothing has fired, so the inbox row is what holds the message.
    expect((await listenerInboxRows(services)).filter((row) => row.line.includes(id))).toHaveLength(1);
    await framesOf(res);
});

// A message whose live stream died with the gateway, replayed plain: its answer is owed to its thread, as a held wake's.
test("a replayed dispatch asking for a channel answer owes the turn's words to the message's thread", async () => {
    const services = fakeServices();
    await services.automations.upsert(listenerAutomation("k-replay"));
    // Told apart from other runs' replies on the shared test history by its own words.
    const answer = `late answer ${randomUUID()}`;
    const app = appFor(services, fakeWake([], [{ kind: "delta", text: answer }, { kind: "done" }]));
    const res = await postJson(app, "/listeners/discord/dispatch?answer=channel", message({ id: `k3-${randomUUID()}`, mentioned: true, thread: "th-1" }));
    expect(res.status).toBe(200);
    await waitFor(
        async () => expect((await owedReplies(services)).filter((reply) => reply.text === answer)).toMatchObject([{ provider: "discord", channelId: "c1", thread: "th-1" }]),
        SETTLES,
    );
});

// (2026-11-26) Who a signed-in stranger is, for the extension whose listener strangers reach: the Visitor chat's, which the
// daemon verified itself until the chat moved out. A team chat's gateway has no stranger to ask about.
// The shipped discord manifest beside visitor-chat's listener, as a sandbox that installed the Visitor chat holds them.
const withVisitorChat = (): typeof testConfig => {
    const dir = mkdtempSync(join(tmpdir(), "listen-ext-"));
    mkdirSync(join(dir, "discord"));
    copyFileSync(join(testConfig.extensionsDir, "discord", "intentic-extension.json"), join(dir, "discord", "intentic-extension.json"));
    mkdirSync(join(dir, "visitor-chat"));
    const automation = { label: "Visitor chat", channel: { label: "Visitor thread (optional)", placeholder: "every visitor" }, starterPrompt: "A website visitor wrote to you." };
    const listener = { provider: "webchat", strangers: "visitor", events: [{ type: "message", label: "Messages" }], automation };
    const manifest = { publisher: "intentic", name: "visitor-chat", version: "1.0.0", engines: { intentic: "^2.54.0" }, contributes: { listener } };
    writeFileSync(join(dir, "visitor-chat", "intentic-extension.json"), JSON.stringify(manifest));
    return { ...testConfig, extensionsDir: dir };
};

test("identity answers only the owner of a listener strangers reach, and a token that does not verify is a 401", async () => {
    const app = appFor(fakeServices(withVisitorChat()), fakeWake([]));
    const ask = { kind: "google", clientId: "site-client", idToken: "not-a-jwt" };
    expect((await postJson(app, "/listeners/discord/identity", ask)).status).toBe(403);
    expect((await postJson(app, "/listeners/webchat/identity", ask, "discord-token")).status).toBe(403);
    expect((await postJson(app, "/listeners/webchat/identity", { kind: "google" }, "visitor-chat-token")).status).toBe(400);
    const refused = await postJson(app, "/listeners/webchat/identity", ask, "visitor-chat-token");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "the token did not verify" });
});

// (2026-12-31) A Visitor chat its owner answers: a message is judged and recorded like any other, and starts nothing.
describe("a message a person answers", () => {
    const visitorChat = (): Automation => automationConfig("desk", { trigger: { kind: "listener", provider: "webchat" } });
    const chatParameter = chatVisitor({ id: "visitor-1" });
    const fromVisitor = (over: Record<string, unknown> = {}) =>
        message({
            provider: "webchat",
            channelId: "visitor-1",
            automationId: "desk",
            author: { id: "visitor-1", name: "Ada" },
            content: "Do you ship to Poland?",
            parameters: [chatParameter],
            ...over,
        });
    const desk = async () => {
        const pushed: Parameters<Services["pushSender"]["notifyIfAway"]>[] = [];
        const prompts: string[] = [];
        const services = unstubbed<Services>("services", {
            ...fakeServices(withVisitorChat()),
            pushSender: unstubbed<Services["pushSender"]>("pushSender", {
                notifyIfAway: async (...args) => {
                    pushed.push(args);
                    return { delivered: 1, failed: 0 };
                },
            }),
        });
        await services.automations.upsert(visitorChat());
        const app = appFor(services, fakeWake(prompts));
        const send = async (query: string, body = fromVisitor()) => (await postJson(app, `/listeners/webchat/dispatch?answer=person${query}`, body, "visitor-chat-token")).json();
        return { services, pushed, prompts, send };
    };

    test("is taken with nobody woken, and rings the people who run the sandbox when asked to", async () => {
        const { services, pushed, prompts, send } = await desk();
        expect(await send("")).toEqual({ heard: true });
        expect(pushed).toEqual([]);
        expect(await send("&notify=1")).toEqual({ heard: true });
        expect(pushed).toMatchObject([
            [{ title: "Ada is waiting for an answer", body: "Do you ship to Poland?", tag: "awaited-desk-visitor-1" }, { kind: "operators" }, { weight: "now" }],
        ]);
        expect(pushed[0]?.[0].url).toContain("webchat:desk:visitor-1");
        expect(prompts).toEqual([]);
        expect(await listenerInboxRows(services)).toEqual([]);
        // The roster is written after the answer.
        await waitFor(async () => expect((await services.senders.list("webchat")).map(({ id }) => id)).toEqual(["visitor-1"]), SETTLES);
    });

    test("is not taken from somebody the owner blocked, nor on a chat that is off", async () => {
        const { services, pushed, send } = await desk();
        await services.blocks.add({ kind: "person" }, { all: [{ name: chatParameter.name, value: chatParameter.value }], kind: "spam", why: "Only links." });
        expect(await send("&notify=1")).toEqual({ heard: false });
        const other = fromVisitor({ channelId: "visitor-2", author: { id: "visitor-2", name: "Bo" }, parameters: [chatVisitor({ id: "visitor-2" })] });
        expect(await send("", other)).toEqual({ heard: true });
        await services.automations.setEnabled("desk", false);
        expect(await send("&notify=1", other)).toEqual({ heard: false });
        expect(pushed).toEqual([]);
    });
});
