import { SignInCodeRequestSchema } from "@intentic/sandbox-contract/schemas/system";
import type { Context } from "hono";
import { type AppEnv, personOfRequest } from "../../app-env.js";
import { noteAudit } from "../../audit/audit-http.js";
import type { Services } from "../../composition.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { callerOf } from "../../http/remote-ip.js";
import { ForbiddenError, OWNER_UNREADABLE, OwnerUnreadableError, type Proof } from "../auth.js";
import { createSignInCodes, type SignInCodes } from "./sign-in-code.js";

// The two doors of a one-time sign-in code (sign-in-code.ts): the machine that runs the sandbox has one made, and another
// device trades it for the owner's session there.
export type SignInCodeDeps = Pick<Services, "auth">;

const NO_SIGN_IN = "this daemon has no sign-in";

// A code is ten characters, and whoever sends one is nobody yet.
const REQUEST_BYTES = 4096;

export const signInCodeRawRoutes = defineRawRoutes((services: SignInCodeDeps, codes: SignInCodes = createSignInCodes()) => ({
    // Only a session the machine itself proved (`host`, which stands on its loopback port alone) has one made: a code is
    // that machine's word carried by hand, so a browser holding the owner's Google session makes none.
    "POST /system/session/codes": (c: Context<AppEnv>) => {
        if (services.auth === undefined) {
            return c.json({ error: NO_SIGN_IN }, 404);
        }
        const caller = personOfRequest(c);
        if (caller?.tier !== "owner" || !caller.methods.includes("host")) {
            return c.json({ error: "only the computer that runs this sandbox makes sign-in codes: run `ic sandbox code` there" }, 403);
        }
        return c.json(codes.mint(caller.email));
    },
    "POST /system/session/code": async (c: Context<AppEnv>) => {
        if (services.auth === undefined) {
            return c.json({ error: NO_SIGN_IN }, 404);
        }
        // A body that is not JSON, or too long to be one, is no code, answered as a missing one below.
        const sent = await readBoundedJson(c.req.raw, REQUEST_BYTES);
        const request = SignInCodeRequestSchema.safeParse(sent.kind === "ok" ? sent.value : undefined).data;
        if (request === undefined) {
            return c.json({ error: "a sign-in code is required" }, 400);
        }
        const redeemed = codes.redeem(request.code, callerOf(c));
        if (redeemed.kind === "throttled") {
            return c.json({ error: "too many codes were tried just now: wait a minute and try again" }, 429);
        }
        if (redeemed.kind === "refused") {
            return c.json({ error: "that code is not one this sandbox made, was already used, or has expired" }, 403);
        }
        const proof: Proof = { email: redeemed.email, methods: ["host-code"] };
        noteAudit({ actor: { kind: "member", email: redeemed.email.toLowerCase(), role: "unverified" }, details: { method: "host-code" } });
        try {
            const caller = await services.auth.authorizeProven(proof);
            noteAudit({ actor: { kind: "member", email: caller.email.toLowerCase(), role: caller.tier } });
            const minted = await services.auth.mintSession(caller);
            return c.json({ ...minted, email: caller.email });
        } catch (error) {
            // Refused for the owner it was made for: 403 for somebody who is no longer the owner, 401 for anything else.
            if (error instanceof ForbiddenError) {
                return c.json({ error: error.message }, 403);
            }
            return error instanceof OwnerUnreadableError
                ? c.json({ error: "unauthorized", reason: OWNER_UNREADABLE }, 401)
                : c.json({ error: "unauthorized" }, 401);
        }
    },
}));
