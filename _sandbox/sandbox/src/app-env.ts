import type { ContractRoute } from "@intentic/sandbox-contract/protocol/routes";
import type { Context } from "hono";
import type { ProvenCaller } from "./auth/auth.js";
import { type Actor, NOBODY, personOf } from "./auth/actor.js";
import { opt } from "./opt.js";

// The Hono env: admission (app.ts) stashes who the request comes from and what they may see and change here
// (auth/actor.ts), which the oRPC context below carries to handlers, plus the resolved route matched once per request
// and why the boot keeps its area closed, where it does.
export interface AppEnv {
    Variables: { actor: Actor; route?: ContractRoute | undefined; routeResolved?: boolean; bootHold?: string | undefined };
}

/** Who a request comes from; nobody, who reaches nothing, where nothing admitted it. */
export const actorOfRequest = (c: Context<AppEnv>): Actor => (c.get("actor") as Actor | undefined) ?? NOBODY;

/** The signed-in person behind a request, if one is. For what is theirs alone; what they may reach is the actor's. */
export const personOfRequest = (c: Context<AppEnv>): ProvenCaller | undefined => personOf(actorOfRequest(c));

// Per-request context handed to every oRPC handler. Auth + CORS run as Hono middleware ahead of the oRPC
// catch-all (the daemon owns its own auth), so handlers need nothing beyond the raw request metadata and who asks,
// mirroring the platform/verification-api OrpcContext. The request's AbortSignal reaches
// streaming handlers through oRPC's own `signal` handler option, not this context.
export interface OrpcContext {
    headers: Headers;
    method: string;
    url: string;
    // Whoever asks, always: every check of access reads their `reach`, so none can be asked about nobody by accident.
    actor: Actor;
    // The signed-in person, when that is who asks: attribution and what is theirs alone, never what they may reach.
    identity?: ProvenCaller;
}

/** A request's context as `actor` asks it: the person behind it is read off them here alone, so the two never disagree. */
export const contextAs = (actor: Actor, { headers, method, url }: Pick<OrpcContext, "headers" | "method" | "url">): OrpcContext => ({
    headers,
    method,
    url,
    actor,
    ...opt("identity", personOf(actor)),
});

export const buildOrpcContext = (c: Context<AppEnv>): OrpcContext => {
    const url = new URL(c.req.url);
    return contextAs(actorOfRequest(c), { headers: c.req.raw.headers, method: c.req.method, url: url.pathname + url.search });
};
