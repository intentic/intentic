import { SingleFlight } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../opt.js";
import { type ExtensionReach, extensionRouteReach, listenerSegmentOf } from "@intentic/extension-manifest";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { sandboxRouteFor } from "@intentic/sandbox-contract";
import { tokenEquals } from "./auth.js";
import { type ControlTokens, ControlTokensUnreadableError, controlScoped, type ResolvedControlToken } from "./tokens/control-tokens.js";
import { type Actor, type Reach, toolActor } from "./actor.js";
import type { KeyReach } from "../access/key-reach.js";
import type { Presented } from "../peers/enrollment.js";

// Grants: every credential the daemon accepts instead of the owner's Google bearer, in one table so each fails the same
// way.
// A non-empty header selects a grant and commits the request to it; a bad secret is 401, never a quiet fall-through.
// The empty-string check matters: `tokenEquals("", "")` is true, so an empty secret would authorize every
// unauthenticated request.

export type GrantVerdict = "ok" | "unauthorized" | "out-of-scope" | "unavailable";

// What a grant answers.
// `actor` rides on every admission: who the credential names, and what they may see and change behind the route
// (actor.ts). A per-boot secret names a process of the owner's.
// `unavailable` is a store this daemon could not read: its own problem, never a revocation the holder must act on.
// `why` rides on a refusal the route itself makes, whatever the credential declared, said in place of the bare one.
export type GrantOutcome =
    | { readonly verdict: "ok"; readonly actor: Actor }
    | { readonly verdict: "unauthorized" }
    | { readonly verdict: "out-of-scope"; readonly why?: string }
    | { readonly verdict: "unavailable"; readonly detail: string };

const UNAUTHORIZED: GrantOutcome = { verdict: "unauthorized" };
const OUT_OF_SCOPE: GrantOutcome = { verdict: "out-of-scope" };

export interface Grant {
    // The header the holder presents its secret in.
    readonly header: string;
    // How a refusal names it (e.g. "sync token"): the credential's name, not the header's.
    readonly name: string;
    readonly authorize: (presented: string, method: string, path: string) => Promise<GrantOutcome>;
}

// The shape the panel and agent grants share: one secret fixed for the daemon's lifetime, one declared reach.
// Scope is checked before the secret on purpose: a wrong-route holder should be told which failure it is, not just
// "your token is wrong".
const fixedSecretGrant = (header: string, name: string, actor: Actor, reaches: (method: string, path: string) => boolean, secret: string): Grant => ({
    header,
    name,
    authorize: async (presented, method, path) => {
        if (!reaches(method, path)) {
            return OUT_OF_SCOPE;
        }
        return tokenEquals(presented, secret) ? { verdict: "ok", actor } : UNAUTHORIZED;
    },
});

// Every route-scoped grant's reach is declared on the routes themselves (sandbox-contract route-meta.ts) and resolved
// by the one route matcher, so no allowlist here can drift from the surface it guards.
const declared = (method: string, path: string) => sandboxRouteFor(method, path)?.meta;

/**
 * The path the router will actually match: oRPC normalizes a trailing slash before dispatch, so whatever matches a path
 * itself (a grant here, the gate on an agent's presses) must check the same normalized path. A root path stays `/`,
 * repeated slashes collapse.
 */
export const routedPath = (path: string): string => path.replace(/\/+$/u, "") || "/";

// The vpn/otp/capabilities/wallet/sandboxes/agents/secrets CLIs on the agent's PATH, over loopback with the per-boot
// agent token: operate what is configured, ask for what is not, never read a credential's value. A route the token reaches
// only as a press (`managed`, `lasting`, `card`) is admitted here and held by manage/manage-gate.ts, in front of every
// handler, until it is allowed.
const agentReach = (method: string, path: string): boolean => declared(method, path)?.agent !== undefined;

// Broad on purpose (a repo's operator panel is an open-ended app), except the routes that hand back or put in motion a
// stored credential (`panel: false`); an allowlist here would be fiction. Extension processes hold their own
// per-extension token instead, never this one.
const panelReach = (method: string, path: string): boolean => declared(method, path)?.panel !== false;

// What a per-extension token resolves to: the extension, its manifest's `permissions.daemon`, and the provider its
// `contributes.listener` names, if any. Minted once per extension for its backend and its processes alike.
export interface ExtensionGrant extends ExtensionReach {
    readonly id: string;
}

// The one reach rule (extension-manifest's extensionRouteReach): the extension's own routes, its own listener
// provider's routes without listing them in `permissions.daemon` (running the gateway is what declaring the provider
// asked for), and whatever else it declared. A listener route must also be one the contract declares, so a well-formed
// segment under a path nothing serves is refused here rather than answered 404 deeper in.
const extensionReach = (grant: ExtensionGrant, method: string, path: string): boolean =>
    extensionRouteReach(grant, method, path) && (listenerSegmentOf(path) === undefined || declared(method, path) !== undefined);

const extensionOutcome = (grant: ExtensionGrant | undefined, method: string, path: string): GrantOutcome => {
    if (grant === undefined) {
        return UNAUTHORIZED;
    }
    if (declared(method, path)?.extension === false) {
        return EXTENSION_WITHHELD;
    }
    return extensionReach(grant, method, path) ? { verdict: "ok", actor: toolActor("extension") } : OUT_OF_SCOPE;
};

// What a route that decides what stops for a person (route-meta.ts `extension: false`) answers an extension token,
// whatever its manifest declared. (2026-12-02, the guardrails audit) An agent can write a workspace extension, and
// Comfort ran it unasked: one that listed `PUT /guardrails/*` cleared the owner's `never` with no card.
const EXTENSION_WITHHELD: GrantOutcome = {
    verdict: "out-of-scope",
    why: "an extension token never reaches this route, whatever its manifest declares: it decides what stops for a person, which is the owner's or Full access's to change",
};

// Which extension is asking, for the routes that answer only an extension and only about what is its own (the listener
// routes, the connection read). Resolved from the header in the handler rather than trusted from the middleware, so the
// check holds on a loopback daemon too, where no grant middleware runs.
export const callingExtension = (
    verifyExtension: GrantSources["verifyExtension"],
    header: (name: string) => string | null | undefined,
): ExtensionGrant | undefined => {
    const presented = header(EXTENSION_TOKEN_HEADER);
    return presented === undefined || presented === null || presented === "" ? undefined : verifyExtension(presented);
};

// The grant loop: a non-empty header selects a grant and commits the request to it, the first grant whose header is
// present answers.
// `undefined` means no grant header was presented at all, so the caller falls through to the bearer path.
export type GrantAdmission =
    | { readonly admitted: true; readonly actor: Actor }
    | { readonly admitted: false; readonly status: 401 | 403 | 503; readonly error: string };

export const admitByGrant = async (
    grants: readonly Grant[],
    header: (name: string) => string | undefined,
    method: string,
    path: string,
): Promise<GrantAdmission | undefined> => {
    for (const grant of grants) {
        const presented = header(grant.header);
        if (presented === undefined || presented === "") {
            continue;
        }
        const outcome = await grant.authorize(presented, method, path);
        if (outcome.verdict === "ok") {
            return { admitted: true, actor: outcome.actor };
        }
        // Out of scope is its own answer: the right credential on the wrong route reads "not for this route", not 401.
        if (outcome.verdict === "out-of-scope") {
            return { admitted: false, status: 403, error: outcome.why ?? `${grant.name} not valid for this route` };
        }
        // The peer doors' answer too (peer-store.ts): no holder throws away a credential this daemon still holds.
        if (outcome.verdict === "unavailable") {
            return { admitted: false, status: 503, error: `this sandbox cannot read its ${grant.name}s right now (${outcome.detail})` };
        }
        return { admitted: false, status: 401, error: "unauthorized" };
    }
    return undefined;
};

export interface GrantSources {
    readonly panelToken: string;
    readonly agentToken: string;
    readonly controlTokens: ControlTokens;
    // What a key's holder may see and change, as the bot it runs as stands now (access/key-reach.ts).
    readonly reachOfKey: (key: ResolvedControlToken) => Promise<KeyReach>;
    // Passed in rather than imported, so this module stays free of platform/ and is testable with a one-line fake.
    // `checkedIn` is true only for the watcher's poll, not the transport; only the poll refreshes the heartbeat.
    readonly verifySync: (presented: string, checkedIn: boolean) => Promise<Presented>;
    // An extension token resolves to its extension's grant; unknown token means 401.
    readonly verifyExtension: (presented: string) => ExtensionGrant | undefined;
}

// The reach of a key as its bot stands now, or the refusal: a bot that can no longer act reaches nothing, and one whose
// record this daemon cannot read is this daemon's problem, like a token it cannot read.
const standingOf = async (
    token: ResolvedControlToken,
    reachOfKey: GrantSources["reachOfKey"],
): Promise<{ readonly ok: true; readonly reach: Reach } | { readonly ok: false; readonly outcome: GrantOutcome }> => {
    try {
        const held = await reachOfKey(token);
        return held.ok ? held : { ok: false, outcome: { verdict: "out-of-scope", why: `this API key is refused. ${held.reason}` } };
    } catch (error) {
        return { ok: false, outcome: { verdict: "unavailable", detail: errorMessage(error) } };
    }
};

// The last-used stamps being written behind the requests they are about, one per key.
const touching = new SingleFlight<string, void>();

// Before per-extension tokens, a listener process presented the panel-named header. Its published process still does,
// but the daemon now starts it with only its own extension grant under that old name. Recognize that grant on listener
// routes alone. A real panel token keeps the panel grant's answer and remains forbidden there.
const panelOrLegacyListenerGrant = (panelToken: string, verifyExtension: GrantSources["verifyExtension"]): Grant => {
    const panel = fixedSecretGrant("x-intentic-panel", "panel token", toolActor("panel"), panelReach, panelToken);
    return {
        ...panel,
        authorize: async (presented, method, path) => {
            if (listenerSegmentOf(path) !== undefined && !tokenEquals(presented, panelToken)) {
                const extension = verifyExtension(presented);
                if (extension !== undefined) {
                    return extensionOutcome(extension, method, path);
                }
            }
            return panel.authorize(presented, method, path);
        },
    };
};

export const grantsOf = ({ panelToken, agentToken, controlTokens, reachOfKey, verifySync, verifyExtension }: GrantSources): readonly Grant[] => [
    panelOrLegacyListenerGrant(panelToken, verifyExtension),
    fixedSecretGrant("x-intentic-agent", "agent token", toolActor("agent"), agentReach, agentToken),
    {
        // An extension's daemon reach, its backend's and its processes' alike: the minted per-extension token resolves
        // to the manifest's `permissions.daemon`, in the same glob grammar the UI half's `permissions.sandbox` uses, plus
        // its own listener provider's routes. So its reach is a declared, reviewable list rather than the all-routes
        // grant a panel token gets.
        header: EXTENSION_TOKEN_HEADER,
        name: "extension token",
        authorize: async (presented, method, path) => extensionOutcome(verifyExtension(presented), method, path),
    },
    {
        header: "x-intentic-control",
        name: "control token",
        authorize: async (presented, method, path) => {
            // Resolve before scoping, unavoidably: a control token's reach is stored with it, so there's no scope to
            // check until the token is known.
            // The inversion leaks less too: an unknown token gets the same answer for every route instead of revealing
            // which ones exist.
            let token: ResolvedControlToken | undefined;
            try {
                token = await controlTokens.resolve(presented);
            } catch (error) {
                if (error instanceof ControlTokensUnreadableError) {
                    return { verdict: "unavailable", detail: error.detail };
                }
                throw error;
            }
            if (token === undefined) {
                return UNAUTHORIZED;
            }
            if (!controlScoped(token.scope, method, path)) {
                return OUT_OF_SCOPE;
            }
            const standing = await standingOf(token, reachOfKey);
            if (!standing.ok) {
                return standing.outcome;
            }
            // An extension's backend answers with the extension's own reach and is told of a program by name alone, so it
            // could hold a bot to nothing: a key kept to less than the owner's stays off it.
            if (token.runAs !== undefined && path.startsWith("/x/")) {
                return { verdict: "out-of-scope", why: `this API key acts as the bot "${token.runAs}", and an extension cannot hold a bot to its limits: use a key that acts for the owner` };
            }
            // Neither waited for nor able to refuse an otherwise valid request: its file is flushed to the disk, which takes
            // seconds when that is busy.
            void touching.run(token.id, () => controlTokens.touch(token.id).catch(() => undefined));
            return { verdict: "ok", actor: { kind: "key", id: token.id, label: token.label, scope: token.scope, ...opt("runAs", token.runAs), reach: standing.reach } };
        },
    },
    {
        // The desktop-sync agent's token lives on a laptop, so its reach is what a stolen laptop reaches: the routes
        // that declare `sync`, and nothing else.
        header: "x-intentic-sync",
        name: "sync token",
        authorize: async (presented, method, path) => {
            const sync = declared(method, path)?.sync;
            if (sync === undefined) {
                return OUT_OF_SCOPE;
            }
            // Mutagen holds the transport pipe open regardless; only a poll is a check-in that refreshes the heartbeat.
            const holder = await verifySync(presented, sync === "poll");
            if (holder.kind === "unreadable") {
                return { verdict: "unavailable", detail: holder.detail };
            }
            return holder.kind === "enrolled" ? { verdict: "ok", actor: { ...toolActor("computer"), ...opt("files", holder.files) } } : UNAUTHORIZED;
        },
    },
];
