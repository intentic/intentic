import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { type AgentEvent, isTurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { EMAIL_SIGN_IN_OFF, PLATFORM_KEY_UNKNOWN } from "@intentic/sandbox-contract/schemas/system";
import { PROVIDER_VENDOR } from "@intentic/sandbox-contract/models/agent-catalog";
import { RAW_ROUTE_LIST } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { sandboxIdFromToken, sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import { SETTLES, stubEnv, waitFor } from "@intentic/testing/bun";
import type { OpenCodeService } from "./runtimes/opencode/opencode.js";
import { createApp } from "./app.js";
import type { Services } from "./composition.js";
import { workspacePaths } from "./workspace/workspace.js";
import { ForbiddenError, OwnerUnreadableError, PasskeyRequiredError } from "./auth/auth.js";
import { PlatformKeyUnknownError } from "./auth/platform/platform-proofs.js";
import { createAuthConnections } from "./auth/connections.js";
import { createLogger } from "./logger.js";
import { createBootTracker } from "./system/boot/boot.js";
import type { AgentRequest } from "./agent/providers/agent-request.js";
import { ROUTED_BROWSER_SERVER } from "./browser/tools/browser-tools.js";
import { testConfig } from "./env.config.testing.js";
import { clientFor, collect, errorCode, postJson, proven, rejectForbidden } from "./harness/route-client.testing.js";
import { rejectAuth } from "./auth/auth-slice.testing.js";
import { fakeHistory, tempWorkspace } from "./harness/route-fakes.testing.js";
import { fakeFiles } from "./workspace/workspace-slice.testing.js";
import { services, withTranslator } from "./harness/route-services.testing.js";
import { testGatewayBase } from "./agent/providers/translator-gateway.testing.js";
import { automationRecord } from "./harness/route-stores.testing.js";
import { memoryAutomationsStore } from "./automations/automations-slice.testing.js";
import { memoryCapabilitiesStore } from "./capabilities/capabilities-slice.testing.js";
import { REMOTE_CLIENT_TIMEOUT_MS } from "./capabilities/mcp-oauth/mcp-call-deadline.js";
import { runAgentTurn, startedRun } from "./harness/route-turns.testing.js";
import { transcriptPageOf } from "./sessions/agent-transcript.js";

// A Nix root of its own with no profile in it, whatever /nix the machine running the suite holds (nix-profile.ts): the
// environment route reports a profile's generation where one exists.
beforeEach(() => {
    stubEnv("INTENTIC_NIX_ROOT", join(tmpdir(), "app-test-no-nix"));
});

// A raw route exists only under its declaration and every declaration is served, in the declared order: the order the
// route matcher reads overlapping routes in, and so the policy every gate applies.
test("the app registers exactly the declared raw routes, in declaration order, ahead of the oRPC catch-all", () => {
    const registered = createApp(services()).routes.map((route) => `${route.method} ${route.path}`);
    // Everything before the first route is middleware, registered on `*`.
    const routes = registered.slice(registered.findIndex((route) => route !== "ALL /*"));
    // A route netd serves itself (RouteMeta `netd`) never reaches the daemon, so the daemon registers none.
    const daemonServed = RAW_ROUTE_LIST.filter((route) => route.meta.netd !== true);
    expect(routes).toEqual([...daemonServed.map((route) => `${route.method} ${route.path.replaceAll(/\{([^}]+)\}/gu, ":$1")}`), "ALL /*"]);
});

// The one read before any sign-in: which sandbox answered (its id is the digest the tunnel hostname and the published port
// derive from), its profile, the proofs a session opens with, and how far its boot has come.
test("GET /health tells a stranger what it needs before signing in, and a loopback daemon names no id and no proofs", async () => {
    const health = async (overrides: Parameters<typeof services>[0] = {}) => (await createApp(services(overrides)).request("/health")).json();
    const loopback = await health();
    expect(loopback).toMatchObject({ ok: true, profile: "container" });
    expect(loopback).not.toHaveProperty("sandboxId");
    expect(loopback).not.toHaveProperty("signIn");
    expect(
        await health({
            config: {
                ...testConfig,
                connectToken: "tok",
                google: { clientId: "cid" },
                platform: { ...testConfig.platform, url: "https://api.intentic.dev" },
                sandbox: { ...testConfig.sandbox, profile: "local" },
            },
            auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
        }),
    ).toMatchObject({ ok: true, sandboxId: sandboxIdFromToken("tok"), profile: "local", signIn: { proofs: ["google", "email", "passkey", "recovery"] } });
});

const refusing = (error: Error) => {
    const refuse = async (): Promise<never> => {
        throw error;
    };
    return createApp(services({ config: { ...testConfig, connectToken: "tok" }, auth: { authorize: refuse, authorizeOwner: refuse } }));
};

// The editor acts on the status and the reason: "ask the owner", "try again", the passkey prompt, or a plain sign-in.
test.each<[string, Error, number, object]>([
    ["another account", new ForbiddenError("not the sandbox owner"), 403, { error: "not the sandbox owner" }],
    ["a proof the owner switched off", new ForbiddenError("ask its owner", EMAIL_SIGN_IN_OFF), 403, { error: "ask its owner", reason: EMAIL_SIGN_IN_OFF }],
    ["a missing or invalid token", new Error("no such token: secret detail"), 401, { error: "unauthorized" }],
    ["a platform key not known yet", new PlatformKeyUnknownError(), 401, { error: "unauthorized", reason: PLATFORM_KEY_UNKNOWN }],
    // Fail-closed, and nothing of the file itself: not its path, its contents, nor what was wrong with it.
    ["an owner file nobody can read", new OwnerUnreadableError("the file is not valid JSON"), 401, { error: "unauthorized", reason: "owner-unreadable" }],
    ["a passkey the caller holds", new PasskeyRequiredError(true), 428, { error: "this sandbox requires your passkey", requires: "passkey", enrolled: true }],
    [
        "a passkey the caller has yet to add",
        new PasskeyRequiredError(false),
        428,
        { error: "this sandbox requires a passkey; add one to continue", requires: "passkey", enrolled: false },
    ],
])("the bearer gate answers %s with its own status and reason, and leaves /health open", async (_, error, status, body) => {
    const app = refusing(error);
    const headers = { authorization: "Bearer x" };
    for (const refused of [await app.request("/settings", { headers }), await app.request("/system/session", { method: "POST", headers })]) {
        expect(refused.status).toBe(status);
        expect(await refused.json()).toEqual(body);
    }
    expect((await app.request("/health")).status).toBe(200);
});

// /health answers a stranger with the sandbox id, which the loopback port and every preview hostname derive from, so CORS
// is what keeps an arbitrary page from reading it. The desktop app's bundled page opens this machine's sandboxes with no
// network (auth/browser-origins.ts): its origin is admitted only on a request netd marked as arriving on the loopback
// port, never on the tunnel, where every Tauri app on every machine would share it.
test("CORS names the configured origins, one label under a family, and the desktop app's page on the loopback port alone", async () => {
    const app = createApp(
        services({
            config: { ...testConfig, connectToken: "tok", webOrigin: "https://app.intentic.dev,https://localhost:47145,https://*.webview.example.net" },
            auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
        }),
    );
    const admits = async (origin: string, listener?: string): Promise<boolean> => {
        const headers = { origin, ...(listener === undefined ? {} : { "x-intentic-listener": listener }) };
        const allowed = (await app.request("/health", { headers })).headers.get("access-control-allow-origin");
        // Reflected verbatim or absent: never a wildcard, never someone else's origin.
        expect([origin, null]).toContain(allowed);
        return allowed !== null;
    };
    for (const origin of ["https://app.intentic.dev", "https://localhost:47145", "https://0a1b2c.webview.example.net"]) {
        expect([origin, await admits(origin)]).toEqual([origin, true]);
    }
    for (const origin of [
        "https://evil.example",
        "https://app.intentic.dev.evil.example",
        "https://a.b.webview.example.net",
        "https://webview.example.net",
        "https://x.webview.example.net.evil.dev",
    ]) {
        expect([origin, await admits(origin), await admits(origin, "loopback")]).toEqual([origin, false, false]);
    }
    for (const origin of ["tauri://localhost", "http://tauri.localhost"]) {
        expect([origin, await admits(origin, "loopback"), await admits(origin), await admits(origin, "tunnel")]).toEqual([origin, true, false, false]);
    }
    const preflight = await app.request("/agents/attention", {
        method: "OPTIONS",
        headers: { origin: "tauri://localhost", "x-intentic-listener": "loopback", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
});

test("the boot gate holds data routes until the chain converges, and lets the probe, the terminals and the session exchange through", async () => {
    const boot = createBootTracker(createLogger(testConfig));
    boot.declare([{ key: "registry", label: "Loading conversations" }]);
    const app = createApp(services({ boot }));
    let settled = false;
    const held = Promise.resolve(app.request("/settings")).finally(() => (settled = true));

    expect(await (await app.request("/health")).json()).toMatchObject({ boot: { ready: false, steps: [{ key: "registry", state: "pending" }] } });
    // It mints the credential a browser needs to open /events; loopback has none to mint, which is its own answer.
    expect((await postJson(app, "/system/session")).status).toBe(401);
    // The terminal panel is on screen while the chain runs: held, it would spend its retries on deadlines.
    expect((await app.request("/system/terminals")).status).toBe(200);
    expect(settled).toBe(false);

    boot.finish();
    expect((await held).status).toBe(200);
    expect(await (await app.request("/health")).json()).toMatchObject({ boot: { ready: true } });
});

// By area: a route waits for its own, one that names none for the whole boot, and a preflight for nothing.
test("with the areas on, a route is answered once its area is open, and a preflight before that", async () => {
    const boot = createBootTracker(createLogger(testConfig), { byArea: true });
    boot.declare([
        { key: "keys", label: "Moving keys", after: [], opens: ["settings"] },
        { key: "repo", label: "Preparing the repo", after: [], opens: ["agents"] },
    ]);
    const app = createApp(services({ boot }));
    const answers: string[] = [];
    const ask = (path: string): Promise<unknown> => Promise.resolve(app.request(path)).then(() => answers.push(path));
    const asked = [ask("/settings"), ask("/agents"), ask("/system/info")];
    const preflight = await app.request("/agents", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    expect(preflight.status).toBe(204);
    expect(answers).toEqual([]);

    await boot.step("keys", async () => undefined);
    await asked[0];
    expect(answers).toEqual(["/settings"]);
    await boot.step("repo", async () => undefined);
    await asked[1];
    expect(answers).toEqual(["/settings", "/agents"]);
    boot.finish();
    await asked[2];
});

// WebSocket upgrades can't carry an Authorization header, so this route mints a one-shot ticket the URL carries instead.
test("POST /system/ws-ticket mints for a verified caller only, and has nothing to bind in loopback mode", async () => {
    const minted = await postJson(createApp(services({ auth: { authorize: async () => proven("o@x.com", "owner"), authorizeOwner: rejectForbidden } })), "/system/ws-ticket");
    expect([minted.status, await minted.json()]).toEqual([200, { ticket: expect.any(String) }]);
    expect((await postJson(refusing(new Error("bad bearer")), "/system/ws-ticket")).status).toBe(401);
    expect((await postJson(createApp(services()), "/system/ws-ticket")).status).toBe(404);
});

// Each fixed-secret credential below is admitted by its own header while the bearer gate rejects everything, so any answer
// but 401 proves the grant (auth/grants.test.ts holds which routes each may reach).
test("a control token's scope widens: editor reads conversations, read observes, drive works, only land merges", async () => {
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const status = async (token: string, path: string, method = "GET") => (await app.request(path, { method, headers: { "x-intentic-control": token } })).status;

    expect(await status("ict_valid", "/sessions")).toBe(200);
    // An unknown token 401s everywhere: no stored scope to check, and saying otherwise leaks which routes exist.
    expect(await status("ict_wrong", "/sessions")).toBe(401);
    expect(await status("ict_valid", "/history/restore", "POST")).toBe(403);

    for (const token of ["ict_read-token", "ict_drive-token"]) {
        expect([token, await status(token, "/agents"), await status(token, "/agents/abc/land", "POST")]).toEqual([token, 200, 403]);
    }
    expect(await status("ict_read-token", "/agent", "POST")).toBe(403);
    expect(await status("ict_drive-token", "/agents/abc/discard", "POST")).toBe(403);
    // Not refused by the scope: the route itself knows no such conversation.
    expect(await status("ict_land-token", "/agents/abc/land", "POST")).not.toBe(403);
    for (const token of ["ict_valid", "ict_read-token", "ict_drive-token", "ict_land-token"]) {
        expect([token, await status(token, "/capabilities")]).toEqual([token, 403]);
    }
});

test("POST /system/sessions/revoke re-keys sessions, closes live access, drops tickets, and requires the operating tier", async () => {
    let rotations = 0;
    const close = jest.fn();
    const connections = createAuthConnections();
    connections.register({ email: "owner@x.com", tier: "owner" }, close);
    const auth = {
        authorize: async () => proven("member@x.com", "collaborator"),
        authorizeOwner: rejectForbidden,
        rotateSessions: async () => void (rotations += 1),
        connections,
    };
    // A verified lower role gets 403 and nothing rotates.
    expect((await postJson(createApp(services({ auth })), "/system/sessions/revoke")).status).toBe(403);
    expect(rotations).toBe(0);

    const ownerServices = services({
        auth: { ...auth, authorize: async () => proven("owner@x.com", "owner"), authorizeOwner: async () => {} },
    });
    const ticket = ownerServices.wsTickets.mint({ email: "owner@x.com", tier: "owner" });
    const owner = createApp(ownerServices);
    expect((await postJson(owner, "/system/sessions/revoke")).status).toBe(200);
    expect(rotations).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(ownerServices.wsTickets.redeem(ticket)).toBeUndefined();
});

test("account deletion can retire owner access permanently, and a member can remove only self", async () => {
    const ownerClose = jest.fn();
    const ownerConnections = createAuthConnections();
    ownerConnections.register({ email: "owner@x.com", tier: "owner" }, ownerClose);
    const disable = jest.fn(async () => {});
    const rotate = jest.fn(async () => {});
    const ownerServices = services({
        auth: {
            authorize: async () => proven("owner@x.com", "owner"),
            authorizeOwner: async () => {},
            authorizeRetirement: async () => {},
            disableBrowserAccess: disable,
            rotateSessions: rotate,
            connections: ownerConnections,
        },
    });
    const ownerTicket = ownerServices.wsTickets.mint({ email: "owner@x.com", tier: "owner" });
    expect((await postJson(createApp(ownerServices), "/system/access/disable")).status).toBe(200);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(rotate).toHaveBeenCalledTimes(1);
    expect(ownerClose).toHaveBeenCalledTimes(1);
    expect(ownerServices.wsTickets.redeem(ownerTicket)).toBeUndefined();

    // A prior partial deletion already disabled ordinary authorize(); retirement bypasses only that gate and
    // re-verifies the owner.
    // A retry can then finish instead of staying locked out by the earlier attempt.
    const retiredServices = services({
        auth: {
            authorize: async () => {
                throw new Error("browser access has been removed");
            },
            authorizeRetirement: async () => {},
            disableBrowserAccess: disable,
            rotateSessions: rotate,
        },
    });
    expect((await postJson(createApp(retiredServices), "/system/access/disable")).status).toBe(200);
    expect(disable).toHaveBeenCalledTimes(2);

    const removed: string[] = [];
    const memberClose = jest.fn();
    const memberConnections = createAuthConnections();
    memberConnections.register({ email: "member@x.com", tier: "viewer" }, memberClose);
    const memberServices = services({
        auth: {
            authorize: async () => proven("member@x.com", "viewer"),
            authorizeOwner: rejectForbidden,
            connections: memberConnections,
        },
        members: { list: async () => [], add: async () => {}, remove: async (email) => void removed.push(email) },
    });
    const memberTicket = memberServices.wsTickets.mint({ email: "member@x.com", tier: "viewer" });
    expect((await createApp(memberServices).request("/members/self", { method: "DELETE" })).status).toBe(200);
    expect(removed).toEqual(["member@x.com"]);
    expect(memberClose).toHaveBeenCalledTimes(1);
    expect(memberServices.wsTickets.redeem(memberTicket)).toBeUndefined();

    const ownerCannotSelfRemove = createApp(
        services({ auth: { authorize: async () => proven("owner@x.com", "owner"), authorizeOwner: async () => {} } }),
    );
    expect((await ownerCannotSelfRemove.request("/members/self", { method: "DELETE" })).status).toBe(400);
});

test("the enrollment-minted sync token reads /ports, files its own machine report, and nothing else", async () => {
    stubEnv("HOME", mkdtempSync(join(tmpdir(), "sync-token-home-")));
    // Bearer auth rejects everything, so a 200 proves the sync-token branch authorized the read.
    const svc = services({
        auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
        config: {
            ...testConfig,
            connectToken: "token",
            historyRoot: mkdtempSync(join(tmpdir(), "sync-history-")),
            sandbox: { ...testConfig.sandbox, publicUrl: "https://sandbox-abc.example.com" },
        },
        scanPorts: async () => [{ port: 3000, host: "127.0.0.1", forwardable: true }],
    });
    const app = createApp(svc);
    const enrolled = await app.request("/system/authorized-key", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-pair": svc.syncPairings.mint("mirror").token },
        body: JSON.stringify({ key: "ssh-ed25519 AAAAA laptop" }),
    });
    expect(enrolled.status).toBe(200);
    const { syncToken } = (await enrolled.json()) as { syncToken: string };
    expect(syncToken).toMatch(/^ist_/);

    const withToken = (path: string, method = "GET") => app.request(path, { method, headers: { "x-intentic-sync": syncToken } });
    const list = await withToken("/ports");
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ ports: [{ port: 3000, host: "127.0.0.1", forwardable: true, forwarded: false }] });
    // Record only the device report carried by the enrollment token.
    // Filed under the enrollment that presented the token; `hostname` in the body is a label, never an identity.
    const report = {
        hostname: "laptop",
        os: "linux",
        sandboxes: [],
        pairings: [{ sandboxId: "sandbox-abc.example.com", mode: "mirror" }],
        ports: [{ port: 3000, host: "127.0.0.1", sandboxId: "sandbox-abc.example.com", state: "mirrored" }],
        agent: { running: true, pid: 42, installed: "0.1.0" },
        capturedAt: 1_700_000_000_000,
    };
    const filed = await app.request("/system/sync/report", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-sync": syncToken },
        body: JSON.stringify(report),
    });
    expect(filed.status).toBe(200);
    // Paired for the ports alone, it is told nothing of the files; a computer that syncs them reaches the workspace's change
    // signal, and an ask naming no epoch of this run is answered at once.
    expect((await withToken("/system/sync/changes?after=0&epoch=another-run")).status).toBe(403);
    const files = await app.request("/system/authorized-key", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-pair": svc.syncPairings.mint("sync").token },
        body: JSON.stringify({ key: "ssh-ed25519 AAAAB desktop" }),
    });
    const { syncToken: filesToken } = (await files.json()) as { syncToken: string };
    const changes = await app.request("/system/sync/changes?after=0&epoch=another-run", { headers: { "x-intentic-sync": filesToken } });
    expect(changes.status).toBe(200);
    // No scheduler runs here to read the setting, so the copy of the sandbox's own state is said neither way.
    expect(await changes.json()).toEqual({ epoch: expect.any(String), generation: expect.any(Number), stateCopy: {} });
    // A body that isn't a report is refused as malformed: this route takes a shape, not raw JSON.
    const malformed = await app.request("/system/sync/report", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-sync": syncToken },
        body: JSON.stringify({ hostname: "laptop" }),
    });
    expect(malformed.status).toBe(400);
    // A token no enrollment owns cannot file a report for someone else's machine.
    const forged = await app.request("/system/sync/report", {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-sync": "ist_bogus" },
        body: JSON.stringify(report),
    });
    expect(forged.status).toBe(401);

    // Out of scope (403) elsewhere, including port mutations: the token reads one list, writes one report.
    expect((await withToken("/panels")).status).toBe(403);
    expect((await withToken("/ports/forward", "POST")).status).toBe(403);
    expect((await withToken("/system/sync")).status).toBe(403);
    // A bogus token on the in-scope route is plain unauthorized.
    expect((await app.request("/ports", { headers: { "x-intentic-sync": "ist_bogus" } })).status).toBe(401);
});

test("POST /automations/:id/fire skips bearer auth, enforces the door's token from the query or a bearer header, and records a run", async () => {
    const store = memoryAutomationsStore([
        automationRecord("deploy", { trigger: { kind: "event" }, prompt: "handle the event" }),
        automationRecord("paused", { trigger: { kind: "event" }, prompt: "x", enabled: false }),
        automationRecord("cron", { prompt: "x" }),
    ]);
    // Bearer auth rejects everything, so a 200 proves the route's exemption; the door's token is the only gate.
    const composed = services({ automations: store, auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } });
    const app = createApp(composed);
    // The credential lives in the door store, never on the record: this is what an operator copies off the row.
    const deployToken = await composed.doorTokens.ensure("automation", "deploy");
    const pausedToken = await composed.doorTokens.ensure("automation", "paused");
    const fire = (path: string, headers: Record<string, string> = {}) => app.request(path, { method: "POST", body: "payload", headers });

    expect((await fire(`/automations/ghost/fire?token=${deployToken}`)).status).toBe(404);
    // Schedule automations can't be fired externally.
    expect((await fire("/automations/cron/fire?token=anything")).status).toBe(404);
    expect((await fire("/automations/deploy/fire?token=wrong")).status).toBe(401);
    expect((await fire("/automations/deploy/fire")).status).toBe(401);
    expect((await fire(`/automations/paused/fire?token=${pausedToken}`)).status).toBe(409);
    // A caller that can set a header keeps the credential out of the URL, and the header wins over a stale query.
    expect((await fire("/automations/paused/fire?token=stale", { authorization: `Bearer ${pausedToken}` })).status).toBe(409);
    expect((await fire("/automations/deploy/fire", { authorization: "Bearer wrong" })).status).toBe(401);

    const ok = await fire(`/automations/deploy/fire?token=${deployToken}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, receipt: "queued" });
    // The turn runs detached (the fake agent completes instantly) and lands in the run history.
    await waitFor(async () => expect((await store.get("deploy"))?.runs).toHaveLength(1), SETTLES);
    expect((await store.get("deploy"))?.runs[0]?.outcome).toBe("completed");
});

test("automations.run fires by hand on the real path: a disabled automation too, and past the approval gate", async () => {
    const store = memoryAutomationsStore([
        automationRecord("cron", { trigger: { kind: "schedule", cron: "0 3 * * *" }, prompt: "sweep the logs" }),
        // Trying a prompt BEFORE switching the automation on is the main reason to press Run now, so: unlike the
        // webhook, which fails closed at 409 against an outside sender: an off automation still fires by hand.
        automationRecord("paused", { trigger: { kind: "schedule", cron: "0 3 * * *" }, prompt: "x", enabled: false }),
        // requireApproval would hold a scheduled fire in the owner's queue. Their own click is the approval.
        automationRecord("gated", { trigger: { kind: "schedule", cron: "0 3 * * *" }, prompt: "x", requireApproval: true }),
        automationRecord("mentions", { trigger: { kind: "listener", provider: "discord" }, prompt: "x" }),
    ]);
    const client = clientFor(createApp(services({ automations: store })));

    await expect(client.automations.run({ id: "ghost" })).rejects.toThrow();
    // A listener by hand would wake an agent told to handle events and given none.
    await expect(client.automations.run({ id: "mentions" })).rejects.toThrow(/real message/);
    expect((await store.get("mentions"))?.runs).toEqual([]);

    // The turn runs detached; the ack doesn't wait on it since the guard alone can take a minute.
    expect(await client.automations.run({ id: "cron" })).toEqual({ ok: true });
    await waitFor(async () => expect((await store.get("cron"))?.runs).toHaveLength(1), SETTLES);
    expect((await store.get("cron"))?.runs[0]?.outcome).toBe("completed");

    expect(await client.automations.run({ id: "paused" })).toEqual({ ok: true });
    await waitFor(async () => expect((await store.get("paused"))?.runs).toHaveLength(1), SETTLES);

    expect(await client.automations.run({ id: "gated" })).toEqual({ ok: true });
    await waitFor(async () => expect((await store.get("gated"))?.runs).toHaveLength(1), SETTLES);
    expect((await store.get("gated"))?.runs[0]?.outcome).toBe("completed");
});

test("agent.run streams the agent events, fenced by a user snapshot before and a turn snapshot after", async () => {
    const events: AgentEvent[] = [{ kind: "session", sessionId: "s1" }, { kind: "delta", text: "hi" }, { kind: "done" }];
    const triggers: string[] = [];
    const client = clientFor(
        createApp(
            services({
                history: fakeHistory({
                    snapshot: async (trigger) => {
                        triggers.push(trigger);
                        return undefined;
                    },
                }),
                async *agent() {
                    yield* events;
                },
            }),
        ),
    );
    // The repo-sync note this suite's unstubbed git.sync adds lands on the user's row instead, not as a fact.
    const { facts, rows } = await runAgentTurn(client, { prompt: "do it" });
    // The session frame carries the resolved provider and account so resume can use the credential that minted it.
    // Everything else arrives exactly as the adapter streamed it.
    expect(facts).toEqual(events.filter(isTurnFact).map((event) => (event.kind === "session" ? { ...event, provider: "claude", account: "default" } : event)));
    expect(rows).toMatchObject([
        { role: "user", text: "do it" },
        { role: "assistant", text: "hi" },
    ]);
    // Pending user changes are captured before the agent runs; the turn snapshot is agent-only.
    expect(triggers).toEqual(["user", "turn"]);
});

// One agent turn over the whole app, with every runtime's adapter faked: which one ran, on what request, and what it said.
const turnOn = async (overrides: Parameters<typeof services>[0], input: Parameters<typeof runAgentTurn>[1]) => {
    const ran: { runner: string; request: AgentRequest }[] = [];
    const runner = (name: string) =>
        async function* (request: AgentRequest): AsyncGenerator<AgentEvent> {
            ran.push({ runner: name, request });
            yield { kind: "done" };
        };
    const app = services({ agent: runner("claude-code"), codexAgent: runner("codex"), grokAgent: runner("opencode"), geminiAgent: runner("gemini"), ...overrides });
    const { facts } = await runAgentTurn(clientFor(createApp(app)), input);
    return { ran, request: ran[0]?.request, errors: facts.flatMap((fact) => (fact.kind === "error" ? [fact] : [])) };
};

test("agent.run signs with the stored token of the account the turn names, and carries its model and session", async () => {
    const accounts = ["a", "b"].map((id, index) => ({ id, label: id, connectedAt: index }));
    const { request } = await turnOn(
        {
            claudeStore: {
                read: async (id) => ({ id, label: id, connectedAt: 0, accessToken: `tok-${id}` }),
                write: async () => {},
                clear: async () => {},
                list: async () => accounts,
            },
        },
        { prompt: "hi", account: "b", sessionId: "s1", model: "opus" },
    );
    expect(request?.credential).toEqual({ kind: "claude-oauth", token: "tok-b", relay: expect.any(String) });
    expect(request?.spec).toMatchObject({ model: "opus", sessionId: "s1" });
});

const NO_ACCOUNTS = { codex: [], grok: [], kimi: [], gemini: [] };
const signedIn = (provider: "codex" | "kimi" | "gemini") => ({
    config: withTranslator,
    cliProxy: { accounts: async () => ({ ...NO_ACCOUNTS, [provider]: [{ name: `${provider}.json`, label: "user@example.com" }] }) },
    openCode: unstubbed<OpenCodeService>("openCode", { connected: async () => false, sessionExists: async () => true, shielded: async () => true }),
});
const allowance = (vendor: string) => ({ vendor, capacity: expect.any(Function) });

// Served through the daemon's translator gateway on the fixed local bearer; the allowance is named, so a refusal reads as
// that vendor's. Gemini keeps its native runtime even where another harness is asked for by name.
test.each<["codex" | "kimi" | "gemini", string | undefined, string, object]>([
    ["codex", undefined, "codex", { credential: { kind: "codex-endpoint", baseUrl: testGatewayBase("codex"), authToken: "local-bearer", allowance: allowance("ChatGPT") } }],
    ["gemini", undefined, "gemini", {}],
    ["gemini", "claude-code", "gemini", {}],
    [
        "kimi",
        undefined,
        "claude-code",
        { credential: { kind: "routed", baseUrl: testGatewayBase("kimi"), authToken: "local-bearer", allowance: allowance(PROVIDER_VENDOR.kimi) }, spec: { model: "kimi-k3" } },
    ],
    [
        "kimi",
        "codex",
        "codex",
        {
            credential: { kind: "codex-endpoint", baseUrl: testGatewayBase("kimi"), authToken: "local-bearer", hosted: { id: "intentic-kimi", path: "/v1" }, allowance: allowance("Kimi Code") },
            spec: { model: "kimi-k3" },
        },
    ],
    ["kimi", "opencode", "opencode", { credential: { kind: "opencode-route", providerID: "intentic-route-kimi" }, spec: { model: "kimi-k3" } }],
])("agent.run sends %s on harness %p to the %s runtime, on its own route", async (agent, harness, runner, request) => {
    const { ran, errors } = await turnOn(signedIn(agent), { prompt: "hi", agent, ...(harness === undefined ? {} : { harness }) });
    expect(errors).toEqual([]);
    expect(ran).toMatchObject([{ runner, request }]);
});

test.each<[string, Parameters<typeof turnOn>[0], object, object]>([
    [
        "Claude with no account connected",
        { claudeStore: { read: async () => undefined, write: async () => {}, clear: async () => {}, list: async () => [] } },
        {},
        { message: expect.stringContaining("No Claude account connected") },
    ],
    ["Codex with no subscription", { config: withTranslator }, { agent: "codex" }, { code: "subscription-required" }],
    ["Gemini with no Google account", { config: withTranslator }, { agent: "gemini" }, { message: expect.stringContaining("Connect your Google sign-in") }],
    ["Grok on Codex with no Grok sign-in", { config: withTranslator }, { agent: "grok", harness: "codex" }, { code: "subscription-required", message: expect.stringContaining("Grok on Codex") }],
])("agent.run answers %s with what to connect, and starts no runtime", async (_, overrides, input, error) => {
    const { ran, errors } = await turnOn(overrides, { prompt: "hi", ...input });
    expect(ran).toEqual([]);
    expect(errors).toMatchObject([error]);
});

const recordOf = (rows: readonly TranscriptRow[]): Services["transcripts"] =>
    unstubbed<Services["transcripts"]>("transcripts", {
        read: async () => [...rows],
        rows: async () => [...rows],
        append: async () => {},
        page: async (_agent, window = {}) => transcriptPageOf(rows, window),
        lastSaid: async () => rows.findLast((row) => row.role === "assistant")?.text,
        count: async () => rows.length,
        sweep: async () => {},
    });
const ANSWERED: TranscriptRow[] = [
    { role: "user", text: "what is 2+2?", run: "run-earlier" },
    { role: "assistant", text: "4", run: "run-earlier" },
];

// A provider, account or harness switch retires the session; a turn stopped before its runtime wrote the session out leaves
// an id nothing was saved under; a Codex thread can be gone from its own store. The daemon's record outlives all three.
test.each<[string, Parameters<typeof turnOn>[0], object]>([
    ["names no session", {}, {}],
    [
        "names one the sandbox never stored",
        { sessions: { list: async () => [], read: async () => [], readTail: async () => [], search: async () => [], exists: async () => false } },
        { sessionId: "gone" },
    ],
    ["names a Codex thread that is gone", { ...signedIn("codex"), codexThreadExists: async () => false }, { agent: "codex", sessionId: "gone" }],
])("a turn that %s runs fresh, seeded from the conversation's own record", async (_, overrides, input) => {
    const { request, errors } = await turnOn({ ...overrides, transcripts: recordOf(ANSWERED) }, { prompt: "and now?", conversationId: "conv-seeded", ...input });
    expect(errors).toEqual([]);
    expect(request?.spec.sessionId).toBeUndefined();
    expect(request?.spec.prompt).toContain("User: what is 2+2?");
    expect(request?.spec.prompt).toContain("Assistant: 4");
    // The user's actual message closes the prompt, after the preamble.
    expect(request?.spec.prompt?.endsWith("and now?")).toBe(true);
});

test("agent.resume sends a turn the door turned away without seeding its refused copy as history", async () => {
    let seen: AgentRequest | undefined;
    const recorded: TranscriptRow[] = [
        ...ANSWERED,
        { role: "user", text: "fix the pipeline", run: "run-refused" },
        { role: "notice", text: "Sandbox memory is low.", noticeAction: "sendAnyway", sandboxHeld: true, run: "run-refused" },
    ];
    const svc = services({
        async *agent(request) {
            seen = request;
            yield { kind: "done" };
        },
        transcripts: recordOf(recorded),
    });
    const client = clientFor(createApp(svc));
    svc.conversations.send("conv-door", {
        kind: "turn-held",
        held: { reason: "door", input: { prompt: "fix the pipeline", conversationId: "conv-door" }, ran: false, run: "run-refused" },
    });

    await client.agent.resume({ conversationId: "conv-door" });
    expect((await collect(await client.agent.attach({ conversationId: "conv-door" }))).at(-1)).toEqual({ kind: "end" });

    expect(seen?.spec.prompt).toContain("User: what is 2+2?");
    expect(seen?.spec.prompt).not.toContain("User: fix the pipeline");
    expect(seen?.spec.prompt).not.toContain("Sandbox memory is low.");
    expect(seen?.spec.prompt?.endsWith("fix the pipeline")).toBe(true);
    expect(svc.conversations.state("conv-door")?.resume.held).toBeUndefined();
});

test("agent.run merges internal (env) tools with the mcp-kind capabilities for the turn", async () => {
    const { request } = await turnOn(
        {
            tools: [{ name: "obs", url: "https://signoz.example.com/mcp", token: "internal" }],
            capabilities: memoryCapabilitiesStore([{ id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/sse", token: "external" } }]),
        },
        { prompt: "do it" },
    );
    // Internal first, then external mcp capabilities (last-wins on name collisions). The credential-free browser rides
    // after them wherever Chromium is on disk, which is the machine's say, not this merge's
    // (browser-tools.integration.test.ts owns that mount). A card is reached on the turn's door with the turn's own
    // bearer, never at its address with its token (capabilities/mcp-oauth/mcp-remote.ts). The built-in extensions whose
    // servers need a card this turn lacks (ChatGPT a browser) are left out of it.
    const remote = request?.tools.remote?.filter((tool) => tool.name !== ROUTED_BROWSER_SERVER);
    expect(remote).toEqual([
        { name: "obs", url: "https://signoz.example.com/mcp", token: "internal" },
        { name: "linear", url: expect.stringMatching(/\/mcp\/linear$/), token: expect.any(String), timeoutMs: REMOTE_CLIENT_TIMEOUT_MS, connected: true },
        { name: "network", url: expect.stringMatching(/\/mcp\/network$/), token: expect.any(String) },
        { name: "inbox", url: expect.stringMatching(/\/mcp\/inbox$/), token: expect.any(String), onDemand: expect.any(String) },
    ]);
    expect(remote?.[1]?.token).not.toBe("external");
});

test("a card's secret is replaced and revealed alone, and its one-time code is minted without its seed", async () => {
    const cards: Capability[] = [
        { id: "npm", kind: "cli", config: { provider: "npm", token: "npm-1", totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" } },
        { id: "reddit", kind: "browser", config: { platform: "reddit" } },
    ];
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities: memoryCapabilitiesStore(cards) })));
    await client.capabilities.setSecret({ id: "npm", value: "npm-2" });
    // No desired-state repo under test: a capability's reveal works before DevOps scaffolds it.
    expect(await client.secrets.reveal({ key: "npm" })).toEqual({ value: "npm-2" });
    expect(await client.capabilities.otp({ id: "npm" })).toEqual({ code: expect.stringMatching(/^\d{6}$/), secondsRemaining: expect.any(Number) });
    // A card holding neither is CONFLICT; an unknown id is NOT_FOUND.
    expect(await errorCode(client.capabilities.setSecret({ id: "reddit", value: "x" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.otp({ id: "reddit" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.setSecret({ id: "ghost", value: "x" }))).toBe("NOT_FOUND");
    expect(await errorCode(client.capabilities.otp({ id: "ghost" }))).toBe("NOT_FOUND");
});

// A chosen attachment that escapes is refused at the door, not mid-stream: an error frame arrives after the message is
// already in the transcript, which strands the words instead of leaving them in the composer to fix. The composer reads
// `@path` out of pasted text too, so a mention naming nothing here is dropped instead.
test("agent.run hands files over as absolute paths, refuses an attachment escaping the workspace and drops a mention that does", async () => {
    const root = mkdtempSync(join(tmpdir(), "mentions-"));
    writeFileSync(join(root, "notes.md"), "read me");
    const shot = `${STATE_DIR}/records/artifacts/attachments/x/shot.png`;
    const { request, errors } = await turnOn(
        { workspace: workspacePaths(root) },
        { prompt: "", attachments: [shot], mentions: ["/tmp/probe/req.json", "gone.md", "notes.md"] },
    );
    expect(errors).toEqual([]);
    expect(request?.spec.prompt).toContain(join(root, shot));
    expect(request?.spec.prompt).toContain(join(root, "notes.md"));
    expect(request?.spec.prompt).not.toMatch(/req\.json|gone\.md/);
    await expect(
        clientFor(createApp(services())).agent.run({ prompt: "look", conversationId: "conv-escape", attachments: ["../escape.png"] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "invalid attachment path: ../escape.png" });
});

test("a stopped turn settles as stopped, with no error frame reaching the client, the log, or the card", async () => {
    let started: (() => void) | undefined;
    let abort: (() => void) | undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    const aborted = new Promise<void>((resolve) => (abort = resolve));
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    request.signal.addEventListener("abort", () => abort?.(), { once: true });
                    // An answer begun: a stop before one calls the turn back unsent instead (unsent-stop.integration.test.ts).
                    yield { kind: "delta", text: "On it." };
                    started?.();
                    await aborted;
                    yield { kind: "error", message: "Claude Code process exited with code 143" };
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const run = await startedRun(client, { prompt: "long task", conversationId: "conv1", isolated: true });
    // The run is detached: the route acks the id, and the generator chain walks after it.
    // The adapter resuming past its first yield is the barrier: the abort handle is registered and the answer has begun.
    await running;
    // Resolves only once the run has unwound, which is the same barrier the browser's Stop waits on.
    expect(await client.agent.stop({ conversationId: "conv1", run })).toEqual({ stopped: true });

    const { agents } = await client.agents.list();
    expect(agents[0]).toMatchObject({ id: "conv1", status: "stopped" });
    // Nothing in the transcript a window replaying this run would draw as a failure.
    const frames = await collect(await client.agent.attach({ conversationId: "conv1" }));
    expect(frames.filter((frame) => frame.kind === "fact" && frame.fact.kind === "error")).toEqual([]);
    // The record must say the turn stopped short: this has to outlive the window that pressed Stop.
    // Reopening this session on another device, or after the board's Stop, must see the same ending, not a bare
    // composer.
    expect(await client.agents.transcript({ id: "conv1" })).toMatchObject({ ending: { reason: "stopped" } });

    // A second press, arriving after the run it names has ended, is answered rather than refused: nothing was cancelled.
    expect(await client.agent.stop({ conversationId: "conv1", run })).toEqual({ stopped: false });
});

test("revoking a control token cuts the run it is attached to, not only its next request", async () => {
    let started: (() => void) | undefined;
    let abort: (() => void) | undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    const aborted = new Promise<void>((resolve) => (abort = resolve));
    const app = createApp(
        services({
            auth: {
                authorize: async () => proven("owner@example.com", "owner"),
                authorizeOwner: async () => {},
                connections: createAuthConnections(),
            },
            async *agent(request) {
                request.signal.addEventListener("abort", () => abort?.(), { once: true });
                // An answer begun, so the stop below ends a turn that was sent.
                yield { kind: "delta", text: "On it." };
                started?.();
                await aborted;
                yield { kind: "done" };
            },
        }),
    );
    const owner = clientFor(app, { bearer: "owner" });
    const run = await startedRun(owner, { prompt: "long task", conversationId: "conv-control-attach", isolated: true });
    await running;
    const attached = await app.request("/agent/attach", {
        method: "POST",
        headers: { "x-intentic-control": "ict_read-token", "content-type": "application/json" },
        body: JSON.stringify({ conversationId: "conv-control-attach" }),
    });
    expect(attached.status).toBe(200);
    const reader = attached.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    // The head goes out after the attach registered, so once it arrives the revoke has something to cut.
    while (!text.includes("data:")) {
        const next = await reader.read();
        if (next.done) {
            break;
        }
        text += decoder.decode(next.value, { stream: true });
    }

    expect((await app.request("/system/control/tokens/ct-read", { method: "DELETE", headers: { authorization: "Bearer owner" } })).status).toBe(200);

    // A stream nobody cut stays open on the held turn, so a regression fails on this test's timeout.
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
        text += decoder.decode(next.value, { stream: true });
    }
    expect(text).toContain("authorization revoked");
    expect(await owner.agent.stop({ conversationId: "conv-control-attach", run })).toEqual({ stopped: true });
}, 10_000);

test("environment: lower roles read state, maintainers approve/reject, and failures map to statuses", async () => {
    const disk = new Map<string, string>();
    const memoryFiles = fakeFiles({
        read: async (path) => disk.get(path),
        write: async (path, content) => {
            disk.set(path, content as string);
        },
        remove: async (path) => {
            disk.delete(path);
        },
    });
    // A proposal is custom-section content only; the daemon owns the FROM.
    const proposal = "RUN apt-get install -y cowsay\n";
    const hash = sha256Hex(proposal);
    disk.set(`${WORKSPACE_ROOT}/${STATE_DIR}/config/environment.Dockerfile`, proposal);

    // A collaborator sees the state but cannot approve or reject.
    const memberApp = createApp(
        services({
            files: memoryFiles,
            auth: { authorize: async () => proven("member@example.com", "collaborator"), authorizeOwner: rejectForbidden },
        }),
    );
    const seen = await memberApp.request("/environment");
    expect(seen.status).toBe(200);
    expect(await seen.json()).toEqual({ proposal: { content: proposal, hash }, waitsForAgents: true, hardware: { needs: {}, lacks: [] } });
    const approveDenied = await postJson(memberApp, "/environment/approve", { hash });
    expect(approveDenied.status).toBe(403);
    expect(await approveDenied.json()).toEqual({ error: "maintainer access required", floor: "maintainer", reason: "floor" });
    expect((await postJson(memberApp, "/environment/reject")).status).toBe(403);
    expect((await postJson(memberApp, "/environment/remove", { block: "" })).status).toBe(403);
    expect((await postJson(memberApp, "/environment/rebuild-when-idle", { host: "rog", hash })).status).toBe(403);
    expect((await memberApp.request("/environment/rebuild-when-idle", { method: "DELETE" })).status).toBe(403);
    expect((await postJson(memberApp, "/environment/dev-swap-when-idle", { host: "rog" })).status).toBe(403);
    expect((await memberApp.request("/environment/dev-swap-when-idle", { method: "DELETE" })).status).toBe(403);

    // Loopback (no auth) is the owner, like every other route.
    const ownerApp = createApp(services({ files: memoryFiles }));
    expect((await postJson(ownerApp, "/environment/approve")).status).toBe(400);
    expect((await postJson(ownerApp, "/environment/approve", { hash: "stale" })).status).toBe(409);
    const approved = await postJson(ownerApp, "/environment/approve", { hash });
    expect(approved.status).toBe(200);
    // Approve stores the custom section verbatim and returns the daemon-composed approved artifact.
    const state = (await approved.json()) as { proposal: unknown; custom: unknown; approved?: { content: string; hash: string } };
    // Once approved it proposes nothing the custom section lacks, so it no longer reads as a decision waiting.
    expect(state.proposal).toBeUndefined();
    expect(state.custom).toEqual({ content: proposal, hash });
    expect(state.approved?.content).toContain("FROM ghcr.io/intentic/sandbox:stable");
    expect(state.approved?.content).toContain(proposal.trim());
    expect(state.approved?.hash).toBe(sha256Hex(state.approved?.content ?? ""));

    // A rebuild waiting for idle agents names the device and the overlay; a sandbox no device knows by name has none to
    // wait for, and withdrawing when nothing waits is a no-op.
    expect((await postJson(ownerApp, "/environment/rebuild-when-idle", { host: "rog" })).status).toBe(400);
    expect((await postJson(ownerApp, "/environment/rebuild-when-idle", { host: "rog", hash })).status).toBe(409);
    const withdrawn = await ownerApp.request("/environment/rebuild-when-idle", { method: "DELETE" });
    expect(withdrawn.status).toBe(200);
    // SAFETY: every environment route answers the Environment schema; only the field under test is read.
    expect(((await withdrawn.json()) as { rebuildWhenIdle?: unknown }).rebuildWhenIdle).toBeUndefined();
    // A checkout rebuild's restart held until idle names the device that runs it; stopping a wait nobody asked for is a no-op.
    expect((await postJson(ownerApp, "/environment/dev-swap-when-idle", {})).status).toBe(400);
    const unswapped = await ownerApp.request("/environment/dev-swap-when-idle", { method: "DELETE" });
    expect(unswapped.status).toBe(200);
    // SAFETY: every environment route answers the Environment schema; only the field under test is read.
    expect(((await unswapped.json()) as { devSwapWhenIdle?: unknown }).devSwapWhenIdle).toBeUndefined();

    // Remove names the block it takes out; the unnamed section an older release wrote is the block "".
    expect((await postJson(ownerApp, "/environment/remove")).status).toBe(400);
    expect((await postJson(ownerApp, "/environment/remove", { block: "zcode" })).status).toBe(404);
    const removed = await postJson(ownerApp, "/environment/remove", { block: "" });
    expect(removed.status).toBe(200);
    // SAFETY: every environment route answers the Environment schema; only the field under test is read.
    expect(((await removed.json()) as { custom?: { content: string } }).custom?.content).toBe("");
    disk.set(`${WORKSPACE_ROOT}/${STATE_DIR}/config/environment.Dockerfile`, proposal);

    // Reject deletes the proposal; approving with nothing proposed is a 404.
    expect((await postJson(ownerApp, "/environment/reject")).status).toBe(200);
    expect((await postJson(ownerApp, "/environment/approve", { hash })).status).toBe(404);

    // A proposal carrying its own FROM is invalid: the daemon owns the base image.
    disk.set("/work/.intentic/config/environment.Dockerfile", "FROM alpine:latest\n");
    expect((await postJson(ownerApp, "/environment/approve", { hash: sha256Hex("FROM alpine:latest\n") })).status).toBe(400);
});

test("the panel token is accepted in place of a Google bearer (server-side panel → daemon calls)", async () => {
    // Auth rejects every bearer, so a 200 proves the x-intentic-panel token is the only thing admitting the call.
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    expect((await app.request("/panels", { headers: { "x-intentic-panel": "panel-secret" } })).status).toBe(200);
    expect((await app.request("/panels", { headers: { "x-intentic-panel": "wrong" } })).status).toBe(401);
    expect((await app.request("/panels")).status).toBe(401);
});

test("the panel grant's refusal survives the spellings the router treats as the same route", async () => {
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const probe = { id: "zz", kind: "endpoint", config: { baseUrl: "http://127.0.0.1:1/", protocol: "openai", apiKey: "k" } };
    for (const path of ["/capabilities/probe", "/capabilities/probe/", "/capabilities/probe//"]) {
        const response = await app.request(path, {
            method: "POST",
            headers: { "x-intentic-panel": "panel-secret", "content-type": "application/json" },
            body: JSON.stringify(probe),
        });
        expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
    // The credential read is the same rule and gets the same treatment.
    for (const path of ["/capabilities/reddit/connection", "/capabilities/reddit/connection/"]) {
        expect((await app.request(path, { headers: { "x-intentic-panel": "panel-secret" } })).status).toBe(403);
    }
    // Normalizing the path for the grant check must not narrow what a panel legitimately reaches.
    expect((await app.request("/panels/", { headers: { "x-intentic-panel": "panel-secret" } })).status).toBe(200);
});
