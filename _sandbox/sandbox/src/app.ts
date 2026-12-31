import { randomUUID } from "node:crypto";
import type { HttpBindings } from "@hono/node-server";
import { SESSION_PROOF_HEADER } from "@intentic/sandbox-contract/policy/session-proof";
import { presentedBy, SessionProofError } from "./auth/proofs/session-proof.js";
import { CONNECT_TOKEN_HEADER, REQUEST_ID_HEADER, UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { PUBLIC_DOOR_POW_CALLER_HEADER, PUBLIC_DOOR_POW_HEADER } from "@intentic/sandbox-contract/extension-protocol";
import type { RouteMeta } from "@intentic/sandbox-contract/protocol/route-meta";
import type { ContractRoute } from "@intentic/sandbox-contract/protocol/routes";
import { sandboxRouteFor } from "@intentic/sandbox-contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ORPCError } from "@orpc/server";
import { withGitCaller } from "@intentic/base/git";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { compressResponses } from "./http/compress-responses.js";
import { watchResponseLength } from "./http/response-length.js";
import { TRUSTED_HOT_OUTPUTS, withTrustedOutputs } from "./http/trusted-outputs.js";
import { namedJson } from "./http/written-json.js";
import { NOBODY, personActor, toolActor } from "./auth/actor.js";
import { keyReach } from "./access/key-reach.js";
import { bearerFrom, ForbiddenError, OwnerUnreadableError, PasskeyRequiredError } from "./auth/auth.js";
import { PlatformKeyUnknownError } from "./auth/platform/platform-proofs.js";
import { allowedOriginsOf, desktopBundleOnLoopback, originAllowedBy } from "./auth/browser-origins.js";
import { listenerOf } from "./auth/proofs/listener.js";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { orgLocks } from "./org/org-locks.middleware.js";
import { admitByGrant, grantsOf, routedPath } from "./auth/grants.js";
import type { Services } from "./composition.js";
import { type AppEnv, buildOrpcContext } from "./app-env.js";
import { AUDITED_CHANGES, auditRequests } from "./audit/audit-http.js";
import { commitConfigWrites } from "./seams/config-commits/config-write-commits.js";
import { agentPresses } from "./manage/manage-gate.js";
import { opt } from "./opt.js";
import { createRouter } from "./router.js";
import { verifySyncToken } from "./hosts/enrollment/file-access.js";
import { UNROUTED } from "./system/resources/rollups/perf-rollup.js";
import { logContext } from "./logger.js";
import { appRawRoutes } from "./app-raw-routes.js";
import { DEVTOOLS_PATH } from "./browser/devtools/devtools-proxy.js";
import { PREVIEW_PATH } from "./workspace/files/workspace-preview.js";
import { answersOnDisk } from "./http/answers-on-disk.js";
import { serveRawRoutes } from "./http/raw-route-server.js";
import { dispatchStreamMux } from "./http/stream-mux/stream-mux.routes.js";

// Only genuine server faults (5xx) are logged; expected ORPCErrors are the routes' normal control flow.
const logUnexpectedError = (services: Services, error: unknown): void => {
    if (error instanceof ORPCError && error.code !== "INTERNAL_SERVER_ERROR") {
        return;
    }
    services.logger.error({ err: error instanceof Error ? error : new Error(String(error)) }, "unhandled error");
};

// Resolved once per request in timedRequests (or lazily on first middleware access), avoiding repeated route-table
// lookups across boot gate, CORS and auth middlewares.
const resolvedRouteOf = (c: Context<AppEnv>): ContractRoute | undefined => {
    if (c.get("routeResolved") === true) {
        return c.get("route");
    }
    const route = sandboxRouteFor(c.req.method, c.req.path);
    c.set("route", route);
    c.set("routeResolved", true);
    return route;
};

// What a request is held to: the meta of the route it resolves to (sandbox-contract routes.ts), all defaults when no
// route serves it.
const policyOf = (c: Context<AppEnv>): RouteMeta => resolvedRouteOf(c)?.meta ?? {};

// Whether a read names somebody's copy of the workspace, a conversation's checkout or a branch's, which are there once
// the conversations are. The scopes a body carries wait where they are read (workspace/workspace-reads.ts).
const namesCopy = (c: Context<AppEnv>): boolean => c.req.query("agent") !== undefined || c.req.query("branch") !== undefined;

// The label a request's git runs are counted under: the contract route it matched, never the raw path, whose ids would
// split one route into thousands of callers.
const gitCallerOfRequest = (route: ContractRoute | undefined): string => `http ${route?.name ?? "unrouted"}`;

// Outermost: times the answer the browser actually waited for, the only number that also covers the boot gate, auth
// and oRPC validation.
// Streams are exempt since they're long-lived by design; timing them would log every healthy connection as the
// slowest request.
// Also where a request gets its id: the browser's own when it sent one, so a report matches a log line by id, and
// one made here otherwise (the CLI, an extension, curl), so every line of one request still shares a key. Either
// way it is echoed on the answer, which is how a caller that sent none learns what to grep for.
const timedRequests =
    (services: Services): MiddlewareHandler<AppEnv> =>
    async (c, next) => {
        const path = c.req.path;
        // Every answer, streams included: a body shorter than its declared length hangs the browser behind a 200.
        // SAFETY: the daemon is served by @hono/node-server (netd-door.ts), whose binding this is; absent under `app.request`.
        const outgoing = (c.env as Partial<HttpBindings> | undefined)?.outgoing;
        watchResponseLength(outgoing, c.req.method, (mismatch) =>
            services.logger.warn({ method: c.req.method, path, ...mismatch }, "http: an answer's body did not match the length it declared"),
        );
        const route = resolvedRouteOf(c);
        // Git a request runs is counted under its route (gitRunCallers), a stream's too: what it starts runs as long as it.
        if (route?.meta.stream === true) {
            return withGitCaller(gitCallerOfRequest(route), next);
        }
        const from = process.hrtime.bigint();
        const requestId = c.req.header(REQUEST_ID_HEADER) ?? randomUUID();
        // Git the request runs is counted under its route (gitRunCallers); a span inside it names a narrower caller.
        await logContext.run({ requestId }, () => withGitCaller(gitCallerOfRequest(route), next));
        c.header(REQUEST_ID_HEADER, requestId);
        // A turn's MCP call (`/mcp/<mount>`, agent/tools/turn-mounts.routes.ts) lasts as long as the tool it runs: a
        // device's command, a browser's page load, seconds to minutes by design. Under http.request those topped every
        // ranking and buried the reads a person waits on, so they are their own op with their own budget.
        const mount = /^\/mcp\/([^/]+)/u.exec(path)?.[1];
        services.perf.record(mount === undefined ? "http.request" : "mcp.call", Number(process.hrtime.bigint() - from) / 1e6, {
            method: c.req.method,
            path,
            // What the rollups file it under (perf-rollup.ts); an MCP call's own path names its mount, which its route does not.
            ...opt("route", mount === undefined ? (route?.path ?? UNROUTED) : undefined),
            status: c.res.status,
            requestId,
        });
    };

// The HTTP API the browser drives directly; when services.auth is set, every route but a declared door verifies the
// caller's session.
// services.boot gates data routes behind the boot chain instead of racing it, while listeners come up as soon as the
// process can serve.
export const createApp = (services: Services): Hono<AppEnv> => {
    const orpcHandler = new OpenAPIHandler(withTrustedOutputs(createRouter(services), TRUSTED_HOT_OUTPUTS), {
        interceptors: [
            async (options) => {
                try {
                    const result = await options.next();
                    if (result.matched) {
                        namedJson(result.response);
                    }
                    return result;
                } catch (error) {
                    // A client that vanished mid-request leaves the stream aborted; oRPC's input decode then throws,
                    // downgraded to a 400 nobody reads.
                    // Not an incident: the bearer middleware awaits authorize() before the body is read, so a cancelled
                    // in-flight POST lands here routinely.
                    if (options.request.signal?.aborted !== true) {
                        logUnexpectedError(services, error);
                    }
                    throw error;
                }
            },
        ],
    });

    const app = new Hono<AppEnv>();

    // Response hardening, above everything so it covers error paths too; only `nosniff` (/workspace/raw serves
    // arbitrary bytes) and Referrer-Policy (the hostname carries the sandbox id) actually matter here.
    // Cross-Origin-Resource-Policy is off: /webchat/widget.js is loaded as a plain <script> from third-party sites,
    // which CORP would block.
    // A previewed web page (workspace/files/workspace-preview.ts) is framed by the editor from another origin and may be
    // opened in a tab of its own, always under a CSP sandbox: X-Frame-Options would refuse the frame its own
    // frame-ancestors admits, and a browser refuses a tab whose answer pairs a sandbox with an opener policy.
    const hardened = secureHeaders({ crossOriginResourcePolicy: false, crossOriginEmbedderPolicy: false });
    // An agent cluster keyed to the daemon's origin means nothing to a page whose origin is opaque, and asking for one
    // only puts a warning in that page's console.
    const previewHardened = secureHeaders({
        crossOriginResourcePolicy: false,
        crossOriginEmbedderPolicy: false,
        xFrameOptions: false,
        crossOriginOpenerPolicy: false,
        originAgentCluster: false,
    });
    // Chromium's DevTools for a page (browser/devtools/) is framed by the editor from another origin too, behind a ticket.
    app.use("*", (c, next) =>
        c.req.path.startsWith(PREVIEW_PATH) || c.req.path.startsWith(DEVTOOLS_PATH) ? previewHardened(c, next) : hardened(c, next),
    );

    // Inside the hardening, outside everything that writes an answer, so every JSON body leaves compressed when the
    // browser accepts it, error bodies included.
    app.use("*", compressResponses());

    app.use("*", timedRequests(services));

    // The boot gate, first so nothing below runs against half-built state; waiting here is strictly less than the
    // connection-refused window it replaces. A route waits for the area it names, or for the whole boot (boot-areas.ts).
    // Read per request, never captured: a boot tracker main() declares after the app is built still gates requests that
    // arrive next.
    app.use("*", async (c, next) => {
        const { beforeBoot, area } = policyOf(c);
        const { boot } = services;
        // A preflight reads nothing of the daemon's; held, it would hold the call behind it on another route's area.
        if (beforeBoot === true || (boot.byArea && c.req.method === "OPTIONS")) {
            return next();
        }
        c.set("bootHold", (await boot.admitted(area)) ?? (namesCopy(c) ? await boot.admitted("agents") : undefined));
        return next();
    });

    // The audit trail's request side (audit/audit-http.ts): above authentication, so a refused change is recorded beside
    // an accepted one, and inside the boot gate, so nothing is recorded against half-built state.
    const audited = auditRequests(services.audit);
    app.use("*", (c, next) => (c.get("bootHold") === undefined ? audited(c, next) : next()));

    // Said before the answer leaves, so what goes by who may reach what (netd, workspace/filesd/files-grants.ts) has heard of a
    // change by the time whoever made it has.
    app.use("*", async (c, next) => {
        await next();
        const route = c.req.method === "OPTIONS" ? undefined : resolvedRouteOf(c)?.name;
        if (route !== undefined && AUDITED_CHANGES.has(route)) {
            services.events.publish("access.touched", { route });
        }
    });

    // CORS is emitted in every auth mode, from the same allowlist the authorizer would use.
    // The local profile needs it too: its host serves the app from its own origin, so the browser preflights loopback
    // like any cross-origin call.
    // The same allowlist a passkey may be bound to (auth/origins.ts).
    const originAllowed = originAllowedBy(allowedOriginsOf(services.config.webOrigin));
    app.use(
        "*",
        cors({
            // The daemon is owner-driven from one origin, except the webchat widget, embedded on third-party sites:
            // reflect the caller's origin there, the route's own allowlist is the real gate.
            // Everywhere else this is an allowlist, never a wildcard, since /health answers a stranger with the sandbox
            // id the loopback port derives from.
            origin: (origin, c) => {
                if (policyOf(c).embedded === true) {
                    return origin ?? "*";
                }
                // Reflect only a match; the first entry for a foreign origin would hide a misconfig. null means no
                // header. The desktop app's own bundled page is a match on the loopback port alone (browser-origins.ts).
                return originAllowed(origin) ||
                    desktopBundleOnLoopback(
                        origin,
                        listenerOf((name) => c.req.header(name)),
                    )
                    ? origin
                    : null;
            },
            allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
            // REQUEST_ID_HEADER must be allow-listed too, or the preflight drops it and the correlation stays empty.
            // content-encoding: an upload the browser gzipped (http/request-body.ts).
            // The proof of work an extension's public door reads (2026-11-26): a page elsewhere sends it, so without them
            // the preflight refuses every call to a route that asks for one, the bug reporter's written reports among them.
            allowHeaders: [
                "authorization",
                "content-type",
                "content-encoding",
                CONNECT_TOKEN_HEADER,
                "x-intentic-base-hash",
                REQUEST_ID_HEADER,
                UNDERTAKING_HEADER,
                SESSION_PROOF_HEADER,
                PUBLIC_DOOR_POW_HEADER,
                PUBLIC_DOOR_POW_CALLER_HEADER,
            ],
            // Chrome's own ceiling, which helps only the few URLs asked again soon. Every call carries `authorization`, so
            // each distinct URL (and a route's inputs are in its URL) is asked about before it is sent, and Chrome 159 was
            // measured (2026-12-22) to remember the answers for only some 16 to 32 URLs, whatever this says: an editor
            // reading 60 or more in turn pays the extra round trip on most calls.
            maxAge: 7200,
        }),
    );

    // Below the CORS headers, or a browser could not read why. A step of the boot that could not be stopped keeps this
    // request's area closed, and may for good: said now, rather than holding the caller for as long.
    app.use("*", async (c, next) => {
        const held = c.get("bootHold");
        return held === undefined ? next() : c.json({ error: held, reason: "boot" }, 503, { "retry-after": "30" });
    });

    if (services.auth !== undefined) {
        const authorize = services.auth.authorize;
        // Built once: secrets are per-boot and the stores are already live, so nothing here is per-request.
        const grants = grantsOf({
            panelToken: services.panelToken,
            agentToken: services.agentToken,
            controlTokens: services.controlTokens,
            reachOfKey: (key) => keyReach(services, key),
            verifySync: (presented, checkedIn) => verifySyncToken(services, presented, checkedIn),
            verifyExtension: (presented) => services.extensionBackend.verifyExtensionToken(presented),
        });
        app.use("*", async (c, next) => {
            const policy = policyOf(c);
            // A door's caller proves themselves to the door: nobody here (auth/actor.ts), whatever else they present.
            c.set("actor", NOBODY);
            if (policy.auth === "door") {
                return next();
            }
            // The non-bearer credentials (a panel, the vpn CLI, a control token, the desktop-sync agent) are admitted
            // only here, per the table in auth/grants.ts.
            // Each names who it is and what they may reach (auth/actor.ts): the owner's own tools everything, a key that
            // acts as a bot what the bot may.
            const admission = await admitByGrant(grants, (name) => c.req.header(name), c.req.method, routedPath(c.req.path));
            if (admission !== undefined) {
                if (!admission.admitted) {
                    return c.json({ error: admission.error }, admission.status);
                }
                c.set("actor", admission.actor);
                return next();
            }
            try {
                const caller = await authorize(bearerFrom(c.req.header("authorization")), c.req.header(CONNECT_TOKEN_HEADER) ?? undefined, {
                    enrolment: policy.enrolment === true,
                    // A session the machine minted stands on its loopback port alone (auth/proofs/proof-methods.ts), and one
                    // bound to a device on a proof its key signed for this request (auth/proofs/session-proof.ts).
                    ...presentedBy((name) => c.req.header(name)),
                });
                c.set("actor", personActor(caller));
                // The tier floor (sandbox-contract protocol/member-reach.ts) applies here, after authentication, in one place: a member below
                // a route's tier gets a 403 naming the tier, and a guest gets one for any door off its own list.
                // Owner-only routes still keep their own in-route gates besides; this floor only keeps a viewer
                // read-only and a collaborator off ship controls.
                const refused = memberRefusal(caller, c.req.method, c.req.path, c.req.query("path"));
                if (refused !== undefined) {
                    return c.json(refused, 403);
                }
            } catch (error) {
                // 403 is a verified identity that isn't the owner/member, with a machine-readable reason where the editor
                // acts on one (an email sign-in the owner has not allowed); 401 reads like any other unreachable daemon.
                if (error instanceof ForbiddenError) {
                    return c.json({ error: error.message, reason: error.reason }, 403);
                }
                // 428: the identity is welcome, the proof is not enough; the body says whether a passkey is held or
                // must first be added (the contract's PasskeyRequired).
                if (error instanceof PasskeyRequiredError) {
                    return c.json({ error: error.message, requires: "passkey", enrolled: error.enrolled }, 428);
                }
                // Still a 401, fail-closed, naming only why: no sign-in can succeed until the host moves the owner file
                // aside, which the auth slice logged with the command that does it; or the daemon has not learned the
                // platform's identity key yet, so the editor retries rather than asking for another sign-in.
                if (error instanceof OwnerUnreadableError || error instanceof PlatformKeyUnknownError) {
                    return c.json({ error: "unauthorized", reason: error.reason }, 401);
                }
                // A bound session whose request was not signed, or by a clock that is off: with this clock beside the
                // reason, so the device that has the key signs again and nobody is asked to sign in.
                if (error instanceof SessionProofError) {
                    return c.json({ error: "unauthorized", reason: error.reason, now: Date.now() }, 401);
                }
                return c.json({ error: "unauthorized" }, 401);
            }
            return next();
        });
    } else {
        // Nobody signs in to a loopback daemon: whoever reaches it is the owner's own tool.
        app.use("*", (c, next) => {
            c.set("actor", toolActor("loopback"));
            return next();
        });
    }

    // An organisation's locks, for every credential alike, the owner's included (org/org-locks.middleware.ts).
    app.use("*", orgLocks(services.orgPolicy));

    // An agent's press on one of the editor's own actions waits here for the guardrails, or a person, to allow it
    // (manage/manage-gate.ts): below the locks, which refuse it whatever they say.
    app.use("*", agentPresses(services));

    // What a request writes to the tracked config files is committed before it is answered (seams/config-commits/config-write-commits.ts),
    // below authentication and the locks, so a refused request costs no git call.
    app.use("*", commitConfigWrites(services));

    // Innermost, so all a request changed is inside it.
    app.use("*", answersOnDisk(services));

    // Every raw route, each under its declaration and in RAW_ROUTES order, so none exists without a policy and the
    // contract alone decides which of two overlapping routes answers (raw-routes.ts); app-raw-routes.ts is every table.
    serveRawRoutes(app, appRawRoutes(services));
    // A window's socket of channels (http/stream-mux/) makes each call to this app, every middleware above included.
    dispatchStreamMux(services, async (request) => app.fetch(request));

    // Everything else flows through the oRPC handler at the root; registered last so /health matches first.
    app.all("/*", async (c) => {
        const result = await orpcHandler.handle(c.req.raw, { context: buildOrpcContext(c) });
        if (result.matched) {
            return result.response;
        }
        return c.notFound();
    });

    return app;
};
