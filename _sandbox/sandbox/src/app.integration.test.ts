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
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { OpenCodeService } from "./runtimes/opencode/opencode.js";

import { createApp } from "./app.js";
import { workspacePaths } from "./workspace/workspace.js";
import { ForbiddenError, OwnerUnreadableError, PasskeyRequiredError } from "./auth/auth.js";
import { PlatformKeyUnknownError } from "./auth/platform/platform-proofs.js";
import { createAuthConnections } from "./auth/connections.js";

import { createLogger } from "./logger.js";

import { createBootTracker } from "./system/boot/boot.js";
import type { PerfFields } from "./system/resources/perf.js";
import { spanSubject } from "./system/resources/rollups/perf-rollup.js";

import type { AgentRequest } from "./agent/providers/agent-request.js";
import { ROUTED_BROWSER_SERVER } from "./browser/tools/browser-tools.js";

import { testConfig } from "./env.config.testing.js";

import { clientFor, collect, errorCode, postJson, proven, rejectForbidden } from "./harness/route-client.testing.js";
import { rejectAuth } from "./auth/auth-slice.testing.js";
import { fakeHistory } from "./harness/route-fakes.testing.js";
import { fakeFiles } from "./workspace/workspace-slice.testing.js";
import { codexConnectedProxy, services, withTranslator } from "./harness/route-services.testing.js";
import { testGatewayBase } from "./agent/providers/translator-gateway.testing.js";
import { automationRecord } from "./harness/route-stores.testing.js";
import { memoryAutomationsStore } from "./automations/automations-slice.testing.js";
import { memoryCapabilitiesStore } from "./capabilities/capabilities-slice.testing.js";
import { runAgentTurn, startedRun } from "./harness/route-turns.testing.js";
import { toolCardOf, toolChildrenOf, transcriptPageOf } from "./sessions/agent-transcript.js";

// A raw route exists only under its declaration and every declaration is served, in the declared order: the order the
// route matcher reads overlapping routes in, and so the policy every gate applies.

// A Nix root of its own with no profile in it, whatever /nix the machine running the suite holds (nix-profile.ts): the
// environment route reports a profile's generation where one exists.
const machineNixRoot = process.env["INTENTIC_NIX_ROOT"];
beforeAll(() => {
    process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "app-nix-"));
});
afterAll(() => {
    if (machineNixRoot === undefined) {
        delete process.env["INTENTIC_NIX_ROOT"];
    } else {
        process.env["INTENTIC_NIX_ROOT"] = machineNixRoot;
    }
});

test("the app registers exactly the declared raw routes, in declaration order, ahead of the oRPC catch-all", () => {
    const registered = createApp(services()).routes.map((route) => `${route.method} ${route.path}`);
    // Everything before the first route is middleware, registered on `*`.
    const routes = registered.slice(registered.findIndex((route) => route !== "ALL /*"));
    // A route netd serves itself (RouteMeta `netd`) never reaches the daemon, so the daemon registers none.
    const daemonServed = RAW_ROUTE_LIST.filter((route) => route.meta.netd !== true);
    expect(routes).toEqual([...daemonServed.map((route) => `${route.method} ${route.path.replaceAll(/\{([^}]+)\}/gu, ":$1")}`), "ALL /*"]);
});

test("a request is timed under the route that served it, and an MCP call under the path that names its mount", async () => {
    const timed: PerfFields[] = [];
    const bag = services();
    const app = createApp({ ...bag, perf: { ...bag.perf, record: (_op, _ms, fields) => void timed.push(fields) } });
    await app.request("/system/devices/marta/stacks");
    await app.request("/ports", { method: "OPTIONS" });
    await app.request("/wp-login.php");
    await app.request("/mcp/browser", { method: "POST" });
    expect(timed.map((fields) => [fields["path"], spanSubject(fields)])).toEqual([
        ["/system/devices/marta/stacks", "GET /system/devices/:id/stacks"],
        ["/ports", "OPTIONS (preflight)"],
        ["/wp-login.php", "GET (unrouted)"],
        ["/mcp/browser", "POST /mcp/browser"],
    ]);
});

test("GET /health reports ok, and names the sandbox so a loopback probe can tell WHICH daemon answered", async () => {
    const res = await createApp(services()).request("/health");
    expect(res.status).toBe(200);
    // No connect token: nothing to name, so no sandboxId in the body.
    expect(await res.json()).toMatchObject({ ok: true });
    expect(await (await createApp(services()).request("/health")).json()).not.toHaveProperty("sandboxId");

    // The id is the same digest the tunnel hostname and the published port derive from.
    const named = await createApp(services({ config: { ...testConfig, connectToken: "tok" } })).request("/health");
    expect(await named.json()).toMatchObject({ ok: true, sandboxId: sandboxIdFromToken("tok") });

    // The profile rides on the liveness probe since a local client needs it before any authenticated read.
    expect(await (await createApp(services()).request("/health")).json()).toMatchObject({ profile: "container" });
    const local = services({ config: { ...testConfig, sandbox: { ...testConfig.sandbox, profile: "local" } } });
    expect(await (await createApp(local).request("/health")).json()).toMatchObject({ profile: "local" });
});

// A tab opened on the sandbox's own address asks for its icon with no session: the ICO answers anyway, before boot too.
test("GET /favicon.ico answers the sandbox's ICO to anyone", async () => {
    const res = await createApp(services()).request("/favicon.ico");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/x-icon");
    const bytes = Buffer.from(await res.arrayBuffer());
    // ICO's header: reserved 0, type 1 (icon), three images.
    expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt16LE(4)]).toEqual([0, 1, 3]);
});

// An editor must know before any sign-in whether this daemon takes the platform's identity assertion, since the route
// list arrives only after one; a loopback daemon asks for no proof and names none.
test("GET /health names the proofs a session opens with, and none on a loopback daemon", async () => {
    expect(await (await createApp(services()).request("/health")).json()).not.toHaveProperty("signIn");
    const guarded = services({
        config: { ...testConfig, connectToken: "tok", google: { clientId: "cid" }, platform: { ...testConfig.platform, url: "https://api.intentic.dev" } },
        auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
    });
    expect(await (await createApp(guarded).request("/health")).json()).toMatchObject({ signIn: { proofs: ["google", "email", "passkey", "recovery"] } });
});

// A refusal of the platform's word names why, so the editor says "ask the owner" or "try again" rather than prompting.
test("a refused identity assertion answers its reason beside the error", async () => {
    const forbidden = createApp(
        services({
            config: { ...testConfig, connectToken: "tok" },
            auth: {
                authorize: async () => {
                    throw new ForbiddenError("email sign-in is not on for you on this sandbox: ask its owner to allow it", EMAIL_SIGN_IN_OFF);
                },
                authorizeOwner: rejectAuth,
            },
        }),
    );
    const refused = await forbidden.request("/system/session", { method: "POST", headers: { authorization: "Bearer pa1.x.y" } });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "email sign-in is not on for you on this sandbox: ask its owner to allow it", reason: EMAIL_SIGN_IN_OFF });
    const unknownKey = createApp(
        services({
            config: { ...testConfig, connectToken: "tok" },
            auth: {
                authorize: async () => {
                    throw new PlatformKeyUnknownError();
                },
                authorizeOwner: rejectAuth,
            },
        }),
    );
    const early = await unknownKey.request("/system/session", { method: "POST", headers: { authorization: "Bearer pa1.x.y" } });
    expect(early.status).toBe(401);
    expect(await early.json()).toEqual({ error: "unauthorized", reason: PLATFORM_KEY_UNKNOWN });
});

// The desktop app's own bundled page opens this machine's sandboxes with no network (auth/browser-origins.ts): its
// origin is admitted only on a request netd marked as arriving on the loopback port, never on the tunnel, where every
// Tauri app on every machine would share it.
test("CORS admits the desktop app's bundled page on the loopback port alone", async () => {
    const app = createApp(
        services({
            config: { ...testConfig, connectToken: "tok", webOrigin: "https://app.intentic.dev" },
            auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
        }),
    );
    const originOf = async (origin: string, listener?: string) => {
        const headers = new Headers({ origin });
        if (listener !== undefined) {
            headers.set("x-intentic-listener", listener);
        }
        return (await app.request("/health", { headers })).headers.get("access-control-allow-origin");
    };
    expect(await originOf("tauri://localhost", "loopback")).toBe("tauri://localhost");
    expect(await originOf("http://tauri.localhost", "loopback")).toBe("http://tauri.localhost");
    expect(await originOf("tauri://localhost")).toBeNull();
    expect(await originOf("tauri://localhost", "tunnel")).toBeNull();
    // The loopback port does not open the daemon to any other page.
    expect(await originOf("https://evil.example", "loopback")).toBeNull();
    // A preflight from the bundled page is answered the same way, with the bearer header allowed.
    const preflight = await app.request("/agents/attention", {
        method: "OPTIONS",
        headers: { origin: "tauri://localhost", "x-intentic-listener": "loopback", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
});

// /health answers a stranger with the sandbox id, which the loopback port also derives from.
// CORS is the actual gate here: without an allowlist, any open page could read the id and derive every preview
// hostname.
test("CORS names the configured origins and no others, so an arbitrary page cannot read /health", async () => {
    const app = createApp(
        services({
            config: { ...testConfig, connectToken: "tok", webOrigin: "https://app.intentic.dev,https://localhost:47145" },
            auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
        }),
    );
    const originOf = async (origin: string) => (await app.request("/health", { headers: { origin } })).headers.get("access-control-allow-origin");

    // Each configured origin is reflected verbatim; a list lets one sandbox serve the hosted SPA and a dev origin.
    expect(await originOf("https://app.intentic.dev")).toBe("https://app.intentic.dev");
    expect(await originOf("https://localhost:47145")).toBe("https://localhost:47145");

    // No auth at all is the local profile's shape: the host serves its own origin and preflights loopback normally.
    const authless = createApp(services({ config: { ...testConfig, webOrigin: "http://127.0.0.1:47188" } }));
    const authlessProbe = await authless.request("/health", { headers: { origin: "http://127.0.0.1:47188" } });
    expect(authlessProbe.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:47188");

    // A family entry admits one floating label (a webview's own origin), not subdomain chains or foreign hosts.
    const family = createApp(services({ config: { ...testConfig, webOrigin: "https://*.webview.example.net" } }));
    const familyOf = async (origin: string) => (await family.request("/health", { headers: { origin } })).headers.get("access-control-allow-origin");
    expect(await familyOf("https://0a1b2c.webview.example.net")).toBe("https://0a1b2c.webview.example.net");
    expect(await familyOf("https://a.b.webview.example.net")).toBeNull();
    expect(await familyOf("https://webview.example.net")).toBeNull();
    expect(await familyOf("https://x.webview.example.net.evil.dev")).toBeNull();

    // Anything else gets no header, not a wildcard or someone else's origin; the browser refuses the read.
    expect(await originOf("https://evil.example")).toBeNull();
    // A lookalike that merely contains a configured origin still gets nothing: reflection is exact-match.
    expect(await originOf("https://app.intentic.dev.evil.example")).toBeNull();

    // The body is still served regardless; CORS decides who may read it, not whether the daemon answers.
    expect(await (await app.request("/health", { headers: { origin: "https://evil.example" } })).json()).toMatchObject({
        ok: true,
        sandboxId: sandboxIdFromToken("tok"),
    });
});

test("GET /health carries the boot progress, so a poller can tell 'starting' from 'serving'", async () => {
    const boot = createBootTracker(createLogger(testConfig));
    boot.declare([{ key: "registry", label: "Loading conversations" }]);
    const app = createApp(services({ boot }));

    expect(await (await app.request("/health")).json()).toMatchObject({
        ok: true,
        boot: { ready: false, steps: [{ key: "registry", label: "Loading conversations", state: "pending" }] },
    });

    boot.finish();
    expect(await (await app.request("/health")).json()).toMatchObject({ boot: { ready: true } });
});

test("the boot gate holds data routes and lets the probe and the session exchange through", async () => {
    const boot = createBootTracker(createLogger(testConfig));
    boot.declare([{ key: "registry", label: "Loading conversations" }]);
    const app = createApp(services({ boot }));

    // A data route parks until the chain converges; an early request waits instead of reading half-built state.
    let settled = false;
    const held = (async (): Promise<Response> => {
        const response = await app.request("/settings");
        settled = true;
        return response;
    })();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    // /system/session must answer straight through: it mints the credential a browser needs to open /events.
    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/system/session", { method: "POST" })).status).not.toBe(200);

    // The terminal panel is on screen while the chain runs, so its list answers now rather than after it: held, the
    // panel spends its retries on deadlines and then says the sandbox couldn't be reached.
    expect((await app.request("/system/terminals")).status).toBe(200);

    boot.finish();
    expect((await held).status).toBe(200);
});

// The third answer the bearer middleware can give: the identity is welcome, the proof is short of the sandbox's rule.
test("a proof the require-passkey policy refuses answers 428 with whether a passkey is held, on every gated route", async () => {
    const enrolled = createApp(
        services({
            auth: {
                authorize: async () => {
                    throw new PasskeyRequiredError(true);
                },
                authorizeOwner: rejectForbidden,
            },
        }),
    );
    const held = await enrolled.request("/settings", { headers: { authorization: "Bearer google" } });
    expect(held.status).toBe(428);
    expect(await held.json()).toEqual({ error: "this sandbox requires your passkey", requires: "passkey", enrolled: true });

    const unenrolled = createApp(
        services({
            auth: {
                authorize: async () => {
                    throw new PasskeyRequiredError(false);
                },
                authorizeOwner: rejectForbidden,
            },
        }),
    );
    const first = await postJson(unenrolled, "/system/session");
    expect(first.status).toBe(428);
    expect(await first.json()).toEqual({ error: "this sandbox requires a passkey; add one to continue", requires: "passkey", enrolled: false });
    // /health stays the unauthenticated probe it always was.
    expect((await unenrolled.request("/health")).status).toBe(200);
});

test("system.session in loopback mode (no auth, no identity) answers 401: there is no session to mint", async () => {
    expect((await postJson(createApp(services({})), "/system/session")).status).toBe(401);
});

// WebSocket upgrades can't carry an Authorization header, so this route mints a one-shot ticket the URL carries
// instead.
// It still has to be gated like any authenticated route: by the middleware, on a header.
test("POST /system/ws-ticket mints a one-shot ticket for the verified caller, and 401s an unauthenticated one", async () => {
    const app = createApp(services({ auth: { authorize: async () => proven("o@x.com", "owner"), authorizeOwner: rejectForbidden } }));
    const response = await postJson(app, "/system/ws-ticket");
    expect(response.status).toBe(200);
    const { ticket } = (await response.json()) as { ticket: string };
    expect(ticket).toEqual(expect.any(String));

    // Rejected bearer means no ticket: the mint itself is the gate.
    const closed = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    expect((await postJson(closed, "/system/ws-ticket")).status).toBe(401);
});

test("/system/ws-ticket 404s in loopback mode: no identity to bind, and the upgrades are ungated there", async () => {
    expect((await postJson(createApp(services({})), "/system/ws-ticket")).status).toBe(404);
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

test("an editor-scoped control token reaches the agent-conversation surface and NOTHING else", async () => {
    // Auth rejects every bearer, so any 2xx below proves the x-intentic-control path admitted the call.
    const app = createApp(
        services({
            auth: { authorize: rejectAuth, authorizeOwner: rejectAuth },
            sessions: {
                list: async () => [],
                read: async () => [],
                readTail: async () => [],
                search: async () => [],
                exists: async () => true,
            },
        }),
    );
    const editor = { "x-intentic-control": "ict_valid" };
    expect((await app.request("/sessions", { headers: editor })).status).toBe(200);
    // An unknown token 401s everywhere: no stored scope to check, and saying otherwise leaks which routes exist.
    expect((await app.request("/sessions", { headers: { "x-intentic-control": "ict_wrong" } })).status).toBe(401);
    // A real token out of its scope is an explicit 403, not a missing-bearer 401.
    expect((await app.request("/capabilities", { headers: editor })).status).toBe(403);
    expect((await app.request("/history/restore", { method: "POST", headers: editor })).status).toBe(403);
    expect((await app.request("/panels", { headers: editor })).status).toBe(403);
});

test("control-token scopes widen: read observes, drive works, only land merges", async () => {
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const as = (token: string, path: string, method = "GET") => app.request(path, { method, headers: { "x-intentic-control": token } });
    const forbidden = async (token: string, path: string, method = "GET") => (await as(token, path, method)).status === 403;

    // `read` sees the board and refuses every mutation on it.
    expect((await as("ict_read-token", "/agents")).status).toBe(200);
    expect(await forbidden("ict_read-token", "/agent", "POST")).toBe(true);
    expect(await forbidden("ict_read-token", "/agents/abc/land", "POST")).toBe(true);

    // `drive` works the agent but stops at the main tree.
    expect((await as("ict_drive-token", "/agents")).status).toBe(200);
    expect(await forbidden("ict_drive-token", "/agents/abc/land", "POST")).toBe(true);
    expect(await forbidden("ict_drive-token", "/agents/abc/discard", "POST")).toBe(true);

    // `land` is the only scope the merge is open to; NOT_FOUND here proves it reached the route, past the gate.
    expect((await as("ict_land-token", "/agents/abc/land", "POST")).status).not.toBe(403);

    // The floor holds for all three.
    for (const token of ["ict_read-token", "ict_drive-token", "ict_land-token"]) {
        expect(await forbidden(token, "/capabilities")).toBe(true);
        expect(await forbidden(token, "/vpn")).toBe(true);
    }
});

test("bearer middleware maps a ForbiddenError to 403 (wrong account) and any other auth failure to 401", async () => {
    // A verified-but-unauthorized identity gets 403 with the daemon's message verbatim.
    const forbiddenApp = createApp(services({ auth: { authorize: rejectForbidden, authorizeOwner: rejectForbidden } }));
    const forbidden = await forbiddenApp.request("/environment");
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "not the sandbox owner" });

    // A missing/invalid token is 401, indistinguishable from an unreachable daemon.
    const unauthApp = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const unauth = await unauthApp.request("/environment");
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toEqual({ error: "unauthorized" });
});

test("an owner file nobody can read refuses every sign-in with a 401 that names only that", async () => {
    const unreadable = async (): Promise<never> => {
        throw new OwnerUnreadableError("the file is not valid JSON");
    };
    const app = createApp(services({ auth: { authorize: unreadable, authorizeOwner: unreadable } }));
    const refused = await app.request("/environment", { headers: { authorization: "Bearer a-real-google-token" } });
    expect(refused.status).toBe(401);
    // Fail-closed, and nothing of the file itself: not its path, its contents, nor what was wrong with it.
    expect(await refused.json()).toEqual({ error: "unauthorized", reason: "owner-unreadable" });
});

test("the enrollment-minted sync token reads /ports, files its own machine report, and nothing else", async () => {
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "sync-token-home-"));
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
    // Every row names what it is, not just where it answers; an unowned listener is named as such.
    expect(await list.json()).toEqual({
        bridgeHeads: [],
        ports: [
            {
                port: 3000,
                host: "127.0.0.1",
                forwardable: true,
                kind: "system",
                forwarded: false,
                title: "Unclaimed port",
                purpose: "Something is listening here that no process in this sandbox owns, usually container plumbing.",
                origin: "unknown",
            },
        ],
    });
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
    // The same token reaches the workspace's change signal; an ask naming no epoch of this run is answered at once.
    const changes = await withToken("/system/sync/changes?after=0&epoch=another-run");
    expect(changes.status).toBe(200);
    expect(await changes.json()).toEqual({ epoch: expect.any(String), generation: expect.any(Number) });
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
    ]);
    const client = clientFor(createApp(services({ automations: store })));

    await expect(client.automations.run({ id: "ghost" })).rejects.toThrow();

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

test("automations.setEnabled changes only enablement on a security-sensitive automation", async () => {
    const support = automationRecord("support", {
        trigger: { kind: "listener", provider: "webchat", eventType: "message", allowedOrigins: ["https://site.example"] },
        prompt: "answer support questions",
        webchat: {
            access: "google",
            antiBot: "turnstile",
            googleClientId: "client-id",
            turnstileSiteKey: "site-key",
            turnstileSecret: "secret-key",
        },
        allowedTools: ["Read", "Grep"],
        account: "night-account",
        holdForSeconds: 30,
        runs: [{ at: 1, outcome: "completed" }],
    });
    const store = memoryAutomationsStore([support]);
    const client = clientFor(createApp(services({ automations: store })));

    await expect(client.automations.setEnabled({ id: "missing", enabled: false })).rejects.toThrow();
    expect(await client.automations.setEnabled({ id: "support", enabled: false })).toEqual({ ok: true });
    expect(await store.get("support")).toEqual({ ...support, enabled: false });
});

// (2026-11-26) The Visitor chat's old message path is a forward onto its extension's door (moved-doors.routes.ts, whose
// suite has the rest): still anyone's to call from a customer's page, so no bearer, and the caller's origin reflected.
test("POST /webchat/:id/message skips bearer auth and reflects CORS, saying so when the Visitor chat extension is not on", async () => {
    // Bearer auth rejects everything, so reaching the route at all proves the exemption.
    const app = createApp(services({ config: { ...testConfig, webOrigin: "https://app.intentic", extensionsDir: "" }, auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    const answer = await app.request("/webchat/support/message", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://site.example" },
        body: JSON.stringify({ conversationId: "c1", content: "fix the header" }),
    });
    expect(answer.status).toBe(404);
    expect(answer.headers.get("access-control-allow-origin")).toBe("https://site.example");
    expect(await answer.json()).toEqual({ error: "the Visitor chat is now an extension, which this sandbox does not have switched on" });

    // The preflight is answered with the reflected origin too, so the browser lets the cross-site POST through.
    const preflight = await app.request("/webchat/support/message", { method: "OPTIONS", headers: { origin: "https://site.example" } });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://site.example");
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

test("agent.run resolves the oauth token from the sandbox store (not the body) and forwards model/session", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                claudeStore: {
                    read: async (id) => (id === "default" ? { id: "default", label: "Claude", connectedAt: 0, accessToken: "tok-xyz" } : undefined),
                    write: async () => {},
                    clear: async () => {},
                    list: async () => [{ id: "default", label: "Claude", connectedAt: 0 }],
                },
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "do it", sessionId: "s1", model: "opus" });
    expect(seen?.credential).toEqual({ kind: "claude-oauth", token: "tok-xyz", relay: expect.any(String) });
    expect(seen?.spec.model).toBe("opus");
    expect(seen?.spec.sessionId).toBe("s1");
});

test("agent.run selects the Claude account named on the turn and forwards its token", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                claudeStore: {
                    read: async (id) => ({ id, label: id, connectedAt: 0, accessToken: `tok-${id}` }),
                    write: async () => {},
                    clear: async () => {},
                    list: async () => [
                        { id: "a", label: "work", connectedAt: 1 },
                        { id: "b", label: "personal", connectedAt: 2 },
                    ],
                },
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "hi", account: "b" });
    expect(seen?.credential).toEqual({ kind: "claude-oauth", token: "tok-b", relay: expect.any(String) });
});

test("agent.run serves a Codex turn on the translator subscription over the local bearer, no per-turn home", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: codexConnectedProxy,
                async *codexAgent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "codex" });
    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    // Served through the daemon's translator gateway, which places each request on one account, on the fixed local
    // bearer; codexHome falls back to the adapter default. The allowance it spends is named, so a refusal reads as
    // ChatGPT's rather than the harness's own guess.
    expect(seen?.credential).toEqual({
        kind: "codex-endpoint",
        baseUrl: testGatewayBase("codex"),
        authToken: "local-bearer",
        allowance: { vendor: "ChatGPT", capacity: expect.any(Function) },
    });
});

test("agent.run gates a Codex turn with no subscription and no api key as subscription-required", async () => {
    let codexCalled = false;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                async *codexAgent() {
                    codexCalled = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "codex" });
    expect(codexCalled).toBe(false);
    expect(facts.some((fact) => fact.kind === "error" && fact.code === "subscription-required")).toBe(true);
});

// Keep Gemini on its native runtime even when the Claude Code harness is named.
// Asking for the Claude Code harness explicitly must still land on the native runtime, not be honoured.
test("agent.run sends a Gemini turn to the native runtime even when the Claude Code harness is asked for by name", async () => {
    let claudeCodeCalled = false;
    let nativeCalled = false;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: {
                    accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [{ name: "antigravity-user.json", label: "user@gmail.com" }] }),
                    connect: async () => ({ url: "", code: "", state: "", flow: "redirect" as const }),
                    complete: async () => {},
                    disconnect: async () => {},
                    models: async () => [],
                },
                async *agent() {
                    claudeCodeCalled = true;
                    yield { kind: "done" };
                },
                async *geminiAgent() {
                    nativeCalled = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "gemini", harness: "claude-code" });

    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    expect(nativeCalled).toBe(true);
    expect(claudeCodeCalled).toBe(false);
});

test("agent.run serves Kimi K3 on the Kimi Code subscription through the translator", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: {
                    accounts: async () => ({ codex: [], grok: [], kimi: [{ name: "kimi-user.json", label: "Kimi User" }], gemini: [] }),
                    connect: async () => ({ url: "", code: "", state: "", flow: "device" as const }),
                    complete: async () => {},
                    disconnect: async () => {},
                    models: async () => [{ id: "kimi-k3", label: "Kimi K3" }],
                },
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "kimi" });

    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    // Routed, so no subscription token rides along: the credential names the endpoint and whose allowance it spends.
    expect(seen?.credential).toEqual({
        kind: "routed",
        baseUrl: testGatewayBase("kimi"),
        authToken: "local-bearer",
        allowance: { vendor: PROVIDER_VENDOR.kimi, capacity: expect.any(Function) },
    });
    expect(seen?.spec.model).toBe("kimi-k3");
});

test("agent.run keeps a pinned Gemini model the catalog still offers, and refuses one it doesn't", async () => {
    const models = ["gemini-pro-agent", "gemini-3-flash"];
    const geminiConnected = {
        accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [{ name: "antigravity-user.json", label: "user@gmail.com" }] }),
        connect: async () => ({ url: "", code: "", state: "", flow: "redirect" as const }),
        complete: async () => {},
        disconnect: async () => {},
        models: async () => [],
    };
    // Read off the native runner, the only one a Gemini turn reaches; the catalog-membership rule under test is
    // unchanged.
    // geminiModels overrides the direct member the runtime reads, not the derived record.
    const run = async (model?: string): Promise<{ sent: string | undefined; errors: Extract<AgentEvent, { kind: "error" }>[] }> => {
        let seen: AgentRequest | undefined;
        const client = clientFor(
            createApp(
                services({
                    config: withTranslator,
                    cliProxy: geminiConnected,
                    geminiModels: {
                        models: async () => ({
                            models: models.map((id) => ({ id, label: id, inputModalities: ["text" as const] })),
                            default: models[0]!,
                        }),
                        live: async () => models.map((id) => ({ id, label: id, inputModalities: ["text" as const] })),
                    },
                    async *geminiAgent(request) {
                        seen = request;
                        yield { kind: "done" };
                    },
                }),
            ),
        );
        const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "gemini", ...(model === undefined ? {} : { model }) });
        return { sent: seen?.spec.model, errors: facts.flatMap((fact) => (fact.kind === "error" ? [fact] : [])) };
    };
    expect((await run("gemini-3-flash")).sent).toBe("gemini-3-flash");
    // Nothing pinned is the one case that resolves to the catalog's own head.
    expect((await run()).sent).toBe("gemini-pro-agent");

    // A pick this channel no longer lists ends the turn instead of spending another model's allowance under its name:
    // the channel vends Claude, Gemini and GPT-OSS rows on one provider id, each metered separately. The code is what
    // holds the message and reloads the picker in the composer.
    const retired = await run("gemini-2.5-pro");
    expect(retired.sent).toBeUndefined();
    expect(retired.errors.map((fact) => fact.code)).toEqual(["model-unavailable"]);
    expect(retired.errors[0]?.message).toContain("gemini-2.5-pro");
});

// No Google account is still a named-fix refusal; the native runtime owns that gate now, not the routed one.
// Asserted on the message text, since the turn plan speaks prose here rather than a `subscription-required`
// discriminator.
test("agent.run gates a Gemini turn with no Google account connected", async () => {
    let nativeCalled = false;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                async *geminiAgent() {
                    nativeCalled = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "gemini" });

    expect(nativeCalled).toBe(false);
    // The requirement is the provider's spec row (PROVIDER_ACCESS.requirement), naming what the prompt does.
    expect(facts.some((fact) => fact.kind === "error" && /Connect your Google sign-in/.test(String(fact.message)))).toBe(true);
});

// A Gemini turn naming no harness takes the native runtime: agent.routes fills `native` in for any turn omitting the
// field.
// Asserted through which runner ran (geminiAgent vs agent), pinning the dispatch rather than a message.
test("agent.run sends a Gemini turn with no harness to the native OpenCode runtime, not the Claude Code loop", async () => {
    let claudeCodeCalled = false;
    let nativeCalled = false;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                // The native runtime uses the same translator credential as the routed one: one Google account either
                // way.
                cliProxy: {
                    accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [{ name: "antigravity-user.json", label: "user@gmail.com" }] }),
                    connect: async () => ({ url: "", code: "", state: "", flow: "redirect" as const }),
                    complete: async () => {},
                    disconnect: async () => {},
                    models: async () => [],
                },
                async *agent() {
                    claudeCodeCalled = true;
                    yield { kind: "done" };
                },
                async *geminiAgent() {
                    nativeCalled = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "gemini" });

    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    expect(nativeCalled).toBe(true);
    expect(claudeCodeCalled).toBe(false);
});

test("agent.run runs a Codex turn whose thread is gone as a fresh one, rather than refusing it", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: codexConnectedProxy,
                codexThreadExists: async () => false,
                async *codexAgent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "codex", sessionId: "gone" });
    // The dead id is dropped rather than handed on: a resume against it fails opaquely inside the CLI.
    expect(seen?.spec.sessionId).toBeUndefined();
    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
});

test("agent.run sends a Grok turn an explicit live-valid model, replacing an invalid or absent pinned id", async () => {
    const seen: (string | undefined)[] = [];
    const grokApp = () =>
        clientFor(
            createApp(
                services({
                    openCode: unstubbed<OpenCodeService>("openCode", {
                        connected: async () => true,
                        sessionExists: async () => true,
                        xaiModels: async () => ({
                            models: [{ id: "grok-4.20-0309-reasoning", label: "grok-4.20-0309-reasoning" }],
                            default: "grok-4.20-0309-reasoning",
                        }),
                        shielded: async () => true,
                    }),
                    async *grokAgent(request) {
                        seen.push(request.spec.model);
                        yield { kind: "done" };
                    },
                }),
            ),
        );
    await runAgentTurn(grokApp(), { prompt: "hi", agent: "grok", model: "grok-code-fast-1" }); // retired ⇒ live default
    await runAgentTurn(grokApp(), { prompt: "hi", agent: "grok", model: "grok-4.20-0309-reasoning" }); // still served ⇒ kept
    await runAgentTurn(grokApp(), { prompt: "hi", agent: "grok" }); // none ⇒ live default
    expect(seen).toEqual(["grok-4.20-0309-reasoning", "grok-4.20-0309-reasoning", "grok-4.20-0309-reasoning"]);
});

// A provider hosted by another loop is planned from its route: Kimi on Codex rides its own provider block at the
// translator's versioned root, and on OpenCode the shared server's entry for it, named by the credential.
test("agent.run serves Kimi on Codex through its own provider block on the translator", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: { accounts: async () => ({ codex: [], grok: [], kimi: [{ name: "kimi.json", label: "kimi" }], gemini: [] }) },
                async *codexAgent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "kimi", harness: "codex" });
    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    expect(seen?.spec.model).toBe("kimi-k3");
    expect(seen?.credential).toEqual({
        kind: "codex-endpoint",
        baseUrl: testGatewayBase("kimi"),
        authToken: "local-bearer",
        hosted: { id: "intentic-kimi", path: "/v1" },
        allowance: { vendor: "Kimi Code", capacity: expect.any(Function) },
    });
});

test("agent.run serves Kimi on OpenCode on the shared server's entry for its route", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: { accounts: async () => ({ codex: [], grok: [], kimi: [{ name: "kimi.json", label: "kimi" }], gemini: [] }) },
                openCode: unstubbed<OpenCodeService>("openCode", { connected: async () => false, sessionExists: async () => true, shielded: async () => true }),
                async *grokAgent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "kimi", harness: "opencode" });
    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    expect(seen?.spec.model).toBe("kimi-k3");
    expect(seen?.credential).toEqual({ kind: "opencode-route", providerID: "intentic-route-kimi" });
});

test("agent.run refuses Grok on Codex in words naming the translator sign-in it lacks, without starting Codex", async () => {
    let started = false;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                async *codexAgent() {
                    started = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "hi", agent: "grok", harness: "codex" });
    expect(started).toBe(false);
    expect(facts.some((fact) => fact.kind === "error" && fact.code === "subscription-required" && fact.message.includes("Grok on Codex"))).toBe(true);
});

test("agent.run merges internal (env) tools with the mcp-kind capabilities for the turn", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                tools: [{ name: "obs", url: "https://signoz.example.com/mcp", token: "internal" }],
                capabilities: memoryCapabilitiesStore([
                    { id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/sse", token: "external" } },
                ]),
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "do it" });
    // Internal first, then external mcp capabilities (last-wins on name collisions). The credential-free browser rides
    // after them wherever Chromium is on disk, which is the machine's say, not this merge's
    // (browser-tools.integration.test.ts owns that mount). A card is reached on the turn's door with the turn's own
    // bearer, never at its address with its token (capabilities/mcp-oauth/mcp-remote.ts). The built-in extensions whose
    // servers need a card this turn lacks (ChatGPT a browser, Product health a PostHog card) are left out of it.
    const remote = seen?.tools.remote?.filter((tool) => tool.name !== ROUTED_BROWSER_SERVER);
    expect(remote).toEqual([
        { name: "obs", url: "https://signoz.example.com/mcp", token: "internal" },
        { name: "linear", url: expect.stringMatching(/\/mcp\/linear$/), token: expect.any(String) },
        { name: "network", url: expect.stringMatching(/\/mcp\/network$/), token: expect.any(String) },
        { name: "inbox", url: expect.stringMatching(/\/mcp\/inbox$/), token: expect.any(String), onDemand: expect.any(String) },
    ]);
    expect(remote?.[1]?.token).not.toBe("external");
});

test("capabilities.setSecret replaces just the secret, and reveal returns it: even pre-scaffold", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh-1" } };
    const reddit: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit" } };
    const client = clientFor(createApp(services({ capabilities: memoryCapabilitiesStore([github, reddit]) })));
    await client.capabilities.setSecret({ id: "github", value: "gh-2" });
    // No desired-state repo under test: capability reveal works before DevOps scaffolds it.
    expect(await client.secrets.reveal({ key: "github" })).toEqual({ value: "gh-2" });
    // A secretless capability is CONFLICT; an unknown id is NOT_FOUND.
    expect(await errorCode(client.capabilities.setSecret({ id: "reddit", value: "x" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.setSecret({ id: "ghost", value: "x" }))).toBe("NOT_FOUND");
});

test("capabilities.otp mints an expiring code off the stored seed and never reveals it", async () => {
    const npm: Capability = {
        id: "npm",
        kind: "cli",
        config: { provider: "npm", token: "npm-tok", totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" },
    };
    const bare: Capability = { id: "bare", kind: "cli", config: { provider: "npm", token: "npm-tok" } };
    const client = clientFor(createApp(services({ capabilities: memoryCapabilitiesStore([npm, bare]) })));
    const minted = await client.capabilities.otp({ id: "npm" });
    // A six-digit code with its countdown, never anything that could be the seed.
    expect(minted).toEqual({ code: expect.stringMatching(/^\d{6}$/), secondsRemaining: expect.any(Number) });
    expect(minted.secondsRemaining).toBeGreaterThan(0);
    expect(minted.secondsRemaining).toBeLessThanOrEqual(30);
    // A connection without a stored seed is CONFLICT; an unknown id is NOT_FOUND.
    expect(await errorCode(client.capabilities.otp({ id: "bare" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.otp({ id: "ghost" }))).toBe("NOT_FOUND");
});

test("agent.run surfaces a connect-your-account error (not an opaque CLI failure) when no account and no env creds", async () => {
    let agentCalled = false;
    const client = clientFor(
        createApp(
            services({
                claudeStore: { read: async () => undefined, write: async () => {}, clear: async () => {}, list: async () => [] },
                async *agent() {
                    agentCalled = true;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "do it" });
    // The turn never reaches the agent: the user gets an actionable message instead of exit-code-1.
    expect(agentCalled).toBe(false);
    expect(facts.some((fact) => fact.kind === "error" && fact.message.includes("No Claude account connected"))).toBe(true);
});

// A runtime reports its session id in its first frame but writes the session out later; a turn stopped in between
// leaves an id nothing was saved under.
// The record outlives the session, so reopening needs nothing from the user.
test("agent.run reopens a conversation whose session the sandbox never stored, seeded from its own record", async () => {
    let seen: AgentRequest | undefined;
    const recorded: TranscriptRow[] = [
        { role: "user", text: "what is 2+2?" },
        { role: "assistant", text: "4" },
    ];
    const client = clientFor(
        createApp(
            services({
                sessions: {
                    list: async () => [],
                    read: async () => [],
                    readTail: async () => [],
                    search: async () => [],
                    exists: async () => false,
                },
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
                transcripts: {
                    read: async () => recorded,
                    rows: async () => recorded,
                    fork: async () => {},
                    append: async () => {},
                    page: async (_agent, window = {}) => transcriptPageOf(recorded, window),
                    toolChildren: async (_agent, toolId) => toolChildrenOf(recorded, toolId),
                    toolCard: async (_agent, toolId) => toolCardOf(recorded, toolId),
                    lastSaid: async () => recorded.findLast((row) => row.role === "assistant")?.text,
                    count: async () => recorded.length,
                    truncate: async () => 0,
                    migrate: async () => {},
                    sweep: async () => {},
                },
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "and now?", conversationId: "conv-stopped", sessionId: "gone" });
    expect(facts.some((fact) => fact.kind === "error")).toBe(false);
    // Fresh session, carrying what the conversation already said: the same handoff a provider switch gets.
    expect(seen?.spec.sessionId).toBeUndefined();
    expect(seen?.spec.prompt).toContain("User: what is 2+2?");
    expect(seen?.spec.prompt?.endsWith("and now?")).toBe(true);
});

test("agent.run folds a switched conversation's history into the prompt as a role-attributed preamble", async () => {
    let seen: AgentRequest | undefined;
    // The daemon's own record seeds a turn resuming no session, which is what a provider/account/harness switch leaves
    // behind.
    // The client never sends a transcript up the wire.
    const recorded: TranscriptRow[] = [
        { role: "user", text: "what is 2+2?" },
        { role: "assistant", text: "4" },
    ];
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
                transcripts: {
                    read: async () => recorded,
                    rows: async () => recorded,
                    fork: async () => {},
                    append: async () => {},
                    page: async (_agent, window = {}) => transcriptPageOf(recorded, window),
                    toolChildren: async (_agent, toolId) => toolChildrenOf(recorded, toolId),
                    toolCard: async (_agent, toolId) => toolCardOf(recorded, toolId),
                    lastSaid: async () => recorded.findLast((row) => row.role === "assistant")?.text,
                    count: async () => recorded.length,
                    truncate: async () => 0,
                    migrate: async () => {},
                    sweep: async () => {},
                },
            }),
        ),
    );
    // No sessionId: the retired session is exactly the case the preamble exists for.
    await runAgentTurn(client, { prompt: "and now?", conversationId: "conv-switched" });
    expect(seen?.spec.prompt).toContain("continues from another AI runtime");
    expect(seen?.spec.prompt).toContain("User: what is 2+2?");
    expect(seen?.spec.prompt).toContain("Assistant: 4");
    // The user's actual message closes the prompt, after the preamble.
    expect(seen?.spec.prompt?.endsWith("and now?")).toBe(true);
});

// A fix press the door turned away left its prompt in the record under the refusal. The press that sends it again
// carries those words itself, so a session seeded from the record must not be handed the refused copy as history too.
test("agent.resume sends a turn the door turned away without seeding its refused copy as history", async () => {
    let seen: AgentRequest | undefined;
    const recorded: TranscriptRow[] = [
        { role: "user", text: "what is 2+2?", run: "run-earlier" },
        { role: "assistant", text: "4", run: "run-earlier" },
        { role: "user", text: "fix the pipeline", run: "run-refused" },
        { role: "notice", text: "Sandbox memory is low.", noticeAction: "sendAnyway", sandboxHeld: true, run: "run-refused" },
    ];
    const svc = services({
        async *agent(request) {
            seen = request;
            yield { kind: "done" };
        },
        transcripts: {
            read: async () => recorded,
            rows: async () => recorded,
            fork: async () => {},
            append: async () => {},
            page: async (_agent, window = {}) => transcriptPageOf(recorded, window),
            toolChildren: async (_agent, toolId) => toolChildrenOf(recorded, toolId),
            toolCard: async (_agent, toolId) => toolCardOf(recorded, toolId),
            lastSaid: async () => recorded.findLast((row) => row.role === "assistant")?.text,
            count: async () => recorded.length,
            truncate: async () => 0,
            migrate: async () => {},
            sweep: async () => {},
        },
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

test("agent.run folds attachments into the claude prompt as absolute paths, allowing an attachment-only turn", async () => {
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "", attachments: [`${STATE_DIR}/records/artifacts/attachments/x/shot.png`] });
    expect(seen?.spec.prompt).toContain("/work/.intentic/records/artifacts/attachments/x/shot.png");
});

// Refused at the door, not mid-stream: an error frame arrives after the message is already in the transcript, which
// strands the words the user typed instead of leaving them in the composer to fix.
test("agent.run refuses an attachment path escaping the workspace before the turn exists", async () => {
    const client = clientFor(createApp(services()));
    await expect(client.agent.run({ prompt: "look", conversationId: "conv-escape", attachments: ["../escape.png"] })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "invalid attachment path: ../escape.png",
    });
});

// The composer reads `@path` out of the words, so pasted terminal output (curl's `@file`, a `ps` dump) proposes files
// nobody chose. A mention is therefore dropped when it doesn't resolve, where a chosen attachment refuses the turn.
test("agent.run drops a mention that escapes or names no file, and runs the turn with the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "mentions-"));
    writeFileSync(join(root, "notes.md"), "read me");
    let seen: AgentRequest | undefined;
    const client = clientFor(
        createApp(
            services({
                workspace: workspacePaths(root),
                async *agent(request) {
                    seen = request;
                    yield { kind: "done" };
                },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "look", mentions: ["/tmp/probe/req.json", "gone.md", "notes.md"] });

    expect(facts.filter((fact) => fact.kind === "error")).toEqual([]);
    expect(seen?.spec.prompt).toContain(`${root}/notes.md`);
    expect(seen?.spec.prompt).not.toContain("req.json");
    expect(seen?.spec.prompt).not.toContain("gone.md");
});

// Stopping a turn is not a failure: every adapter reports a hard-cancel's unwind as an error frame from the inside.
// The fake agent below reproduces that adapter behavior exactly.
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

// A control token holds no member identity, so it is registered by its id: revoking it ends the attach it holds open.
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
    expect(await seen.json()).toEqual({ proposal: { content: proposal, hash }, waitsForAgents: true });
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

// The panel token, not the panels routes: a server-side panel calls with `x-intentic-panel` instead of a Google bearer.
// /panels is only the route it happens to knock on; the credential is checked in the app's middleware.
test("the panel token is accepted in place of a Google bearer (server-side panel → daemon calls)", async () => {
    // Auth rejects every bearer, so a 200 proves the x-intentic-panel token is the only thing admitting the call.
    const app = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth } }));
    expect((await app.request("/panels", { headers: { "x-intentic-panel": "panel-secret" } })).status).toBe(200);
    expect((await app.request("/panels", { headers: { "x-intentic-panel": "wrong" } })).status).toBe(401);
    expect((await app.request("/panels")).status).toBe(401);
});

// A route a grant refuses must stay refused at every spelling the router treats as the same route.
// Asserted end to end rather than on the regex: two individually-correct path checks can still disagree with each
// other.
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
