import { controlTokensContract } from "@intentic/sandbox-contract/contracts/control-tokens.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { ensureMaintainer, orUnavailable } from "../owner-gates.js";

// Control tokens, minted by the owner or a maintainer, durable and revocable; raw value returned exactly once.
// A token file this build cannot read refuses a mint or a revoke (control-tokens.ts), answered as 503.
// Scope is required, never defaulted: a narrow default 403s the caller's first call, a generous one over-grants.
// Expiry is optional and absent means never, since the same shape serves both a laptop-bound editor token and a
// self-expiring CI secret.

export type ControlTokenRoutesDeps = Pick<Services, "auth" | "controlTokens"> & Partial<Pick<Services, "services">>;

export const createControlTokensRoutes = (services: ControlTokenRoutesDeps) => {
    const i = implement(controlTokensContract).$context<OrpcContext>();
    return {
        mint: i.mint.handler(async ({ input: { scope, label, expiresAt, runAs }, context }) => {
            await ensureMaintainer(services, context.headers);
            // A past expiry asks for a token that could never work, so it is refused before anything is stored.
            if (expiresAt !== undefined && expiresAt <= Date.now()) {
                throw new ORPCError("BAD_REQUEST", {
                    message: "expiresAt must be a future time in epoch milliseconds, or absent for a token that lives until revoked",
                });
            }
            // A token naming a service nobody wrote would start turns that reach nothing (access/principal-chain.ts).
            if (runAs !== undefined && (await services.services?.get(runAs)) === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `no such service: ${runAs}` });
            }
            const named = label?.trim().slice(0, 60);
            // The minter's identity is what the middleware verified for this request, never a field of the body.
            return orUnavailable(() =>
                services.controlTokens.mint(named === undefined || named === "" ? scope : named, scope, {
                    ...opt("createdBy", context.identity?.email),
                    ...opt("expiresAt", expiresAt),
                    ...opt("runAs", runAs),
                }),
            );
        }),
        list: i.list.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { tokens: await services.controlTokens.list() };
        }),
        revoke: i.revoke.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            return orUnavailable(async () => {
                if (!(await services.controlTokens.revoke(input.id))) {
                    throw new ORPCError("NOT_FOUND", { message: "no such token" });
                }
                // Refusing its next request is not enough: an /events or attach stream it opened would keep reading.
                services.auth?.connections.revokeControl(input.id);
                return { ok: true as const };
            });
        }),
    };
};
