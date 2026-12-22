import { z } from "zod";
import { ControlTokenMintedSchema, ControlTokenMintSchema, ControlTokensListSchema } from "../policy/control-scopes.js";
import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";

// Control tokens: durable, revocable credentials for a program, minted by whoever has Full access. Never a token's own to
// mint, list or revoke.
const tokenRoute = procedure.meta({ panel: false, control: "never" });

export const controlTokensContract = {
    list: tokenRoute
        .route({
            method: "GET",
            path: "/system/control/tokens",
            summary: "The access tokens this sandbox has given out",
            description: "Each token's label, what it may do, who minted it, when it expires and when it was last used. Never the token itself.",
        })
        .meta({ floor: "maintainer" })
        .output(ControlTokensListSchema),
    mint: tokenRoute
        .route({
            method: "POST",
            path: "/system/control/tokens",
            summary: "Mint an access token for a program",
            description:
                "Answers the token once; only its hash is kept. The scope is required. Without an expiry it lives until revoked. Name a service in `runAs` and the conversations it starts are held to what that service may reach.",
        })
        .input(ControlTokenMintSchema)
        .output(ControlTokenMintedSchema),
    revoke: tokenRoute
        .route({
            method: "DELETE",
            path: "/system/control/tokens/{id}",
            summary: "Revoke an access token",
            description: "Refuses the token from its next request on, and closes any stream it holds open.",
        })
        .input(z.object({ id: z.string() }))
        .output(OkSchema),
};
