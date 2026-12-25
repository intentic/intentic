import { signInContract } from "@intentic/sandbox-contract/contracts/sign-in.contract";
import { implement } from "@orpc/server";
import type { Context } from "hono";
import type { Services } from "../composition.js";
import type { AppEnv, OrpcContext } from "../app-env.js";
import { bearerFrom, ForbiddenError } from "./auth.js";
import { presentedBy } from "./proofs/session-proof.js";
import { ensureMaintainer } from "./owner-gates.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// What still holds a browser credential to this sandbox, and the three ways to act on it: mint a ticket, sign every
// browser out, or retire access for good.
// Beside the members routes, not in them: this is about what holds a credential, not who may access the sandbox.

export type AccessRoutesDeps = Pick<Services, "auth" | "wsTickets" | "mediaTickets">;

const createAccessRoutes = (services: AccessRoutesDeps) => ({
    // Mints the one-shot ticket a WebSocket upgrade redeems; this route rides the bearer middleware, so the credential
    // is presented in a header, not the query string.
    // Loopback mode has no identity to bind a ticket to and no gate on the upgrades either, so it 404s and the browser
    // connects without one.
    wsTicket: (c: Context<AppEnv>): Response => {
        const identity = c.get("identity");
        if (services.auth === undefined || identity === undefined) {
            return c.json({ error: "no verified identity to mint a ticket for" }, 404);
        }
        return c.json({ ticket: services.wsTickets.mint(identity) });
    },
    // Account deletion: permanently refuses future browser authorization before rotating sessions and closing every
    // live transport; a surviving Google token can't re-establish.
    // Exempt from the bearer middleware so it stays repeatable after a partial attempt already disabled this daemon;
    // the one owner check allowed through is done here.
    disable: async (c: Context<AppEnv>): Promise<Response> => {
        if (services.auth !== undefined) {
            try {
                await services.auth.authorizeRetirement(
                    bearerFrom(c.req.header("authorization")),
                    presentedBy((name) => c.req.header(name)),
                );
            } catch (error) {
                return error instanceof ForbiddenError ? c.json({ error: error.message }, 403) : c.json({ error: "unauthorized" }, 401);
            }
        }
        await services.auth?.disableBrowserAccess();
        await services.auth?.rotateSessions();
        services.auth?.connections.revoke();
        services.wsTickets.revoke();
        services.mediaTickets.revoke();
        return c.json({ ok: true });
    },
});

export const createSignInRoutes = (services: AccessRoutesDeps) => {
    const i = implement(signInContract).$context<OrpcContext>();
    return {
        // Re-keys the session signer so every session minted for this sandbox stops verifying at once, including the
        // owner's own browser, and drops every ticket a session minted, which would otherwise outlive it.
        // The owner's browser just re-establishes silently from its Google credential; loopback mode has nothing to
        // rotate, so it answers ok.
        revokeSessions: i.revokeSessions.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            await services.auth?.rotateSessions();
            services.auth?.connections.revoke();
            services.wsTickets.revoke();
            services.mediaTickets.revoke();
            return { ok: true as const };
        }),
    };
};

// Browser credentials: the one-shot ticket the WebSocket upgrades redeem, minted over HTTP so auth can bind it, and
// retiring access for good, which stays repeatable after a partial attempt.
export const accessRawRoutes = defineRawRoutes((services: AccessRoutesDeps) => {
    const access = createAccessRoutes(services);
    return {
        "POST /system/ws-ticket": access.wsTicket,
        "POST /system/access/disable": access.disable,
    };
});
