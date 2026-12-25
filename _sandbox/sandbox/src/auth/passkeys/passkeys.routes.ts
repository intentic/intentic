import { noteAudit } from "../../audit/audit-http.js";
import { holdsRight, peopleChangeRefusal } from "@intentic/sandbox-contract/schemas/members";
import { passkeysContract } from "@intentic/sandbox-contract/contracts/passkeys.contract";
import { type DaemonSession, PasskeyAssertRequestSchema, PasskeyRecoverRequestSchema } from "@intentic/sandbox-contract/schemas/system";
import { implement, ORPCError } from "@orpc/server";
import type { Context } from "hono";
import type { z } from "zod";
import type { AppEnv, OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { bearerFrom, type Caller, ForbiddenError, OWNER_UNREADABLE, OwnerUnreadableError, type Proof } from "../auth.js";
import { presentedBy } from "../proofs/session-proof.js";
import type { MintedSession } from "../session.js";
import { ensureOwner } from "../owner-gates.js";
import { mintRecoveryCodes, PasskeyError, type StoredCredential, summaryOf } from "./passkey-store.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";

// The sandbox as WebAuthn relying party: each member's own passkeys, the two anonymous doors a passkey signs in
// through, the owner's require-a-passkey switch, and the recovery codes that keep that switch from locking the owner
// out. The anonymous doors are plain routes: each mints the bearer it could not have been asked for.

export type PasskeyRoutesDeps = Pick<Services, "auth" | "passkeys" | "passkeyCeremonies" | "ownerEmail" | "members" | "wsTickets" | "mediaTickets">;

const sameEmail = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

// A ceremony's refusal answers with its own status; anything else is the daemon's fault and propagates as a 500.
const refused = (c: Context, error: unknown): Response => {
    if (error instanceof PasskeyError) {
        return c.json({ error: error.message }, error.status);
    }
    throw error;
};

// A WebAuthn answer is a few kilobytes, and whoever sends one to an anonymous door is nobody yet.
const REQUEST_BYTES = 64 * 1024;

// The request body through its schema, or undefined for anything that is not the expected shape.
const bodyOf = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | undefined> => {
    const sent = await readBoundedJson(c.req.raw, REQUEST_BYTES);
    return schema.safeParse(sent.kind === "ok" ? sent.value : undefined).data;
};

// A bearer refusal on the doors that check their own: 403 for a verified stranger, 401 for everything else.
const denied = (c: Context, error: unknown): Response => {
    if (error instanceof ForbiddenError) {
        return c.json({ error: error.message }, 403);
    }
    // A passkey sign-in refused by an owner file nobody can read says so, as every other door does (app.ts).
    return error instanceof OwnerUnreadableError
        ? c.json({ error: "unauthorized", reason: OWNER_UNREADABLE }, 401)
        : c.json({ error: "unauthorized" }, 401);
};

const sessionOf = (minted: MintedSession, email: string): DaemonSession => ({ ...minted, email });

// Why this caller may not remove a passkey that is not their own, or undefined when they may. Resetting a locked-out
// member is part of running people and access; the owner's own passkeys are the owner's door, which nobody else touches.
const otherPasskeyRefusal = async (services: PasskeyRoutesDeps, caller: Caller, holder: string): Promise<string | undefined> => {
    if (caller.tier === "owner") {
        return undefined;
    }
    if (!holdsRight(caller, "people")) {
        return "only someone who runs people and access may remove another member's passkey";
    }
    const owner = await services.ownerEmail();
    if (owner !== undefined && sameEmail(holder, owner)) {
        return "only the owner may remove the owner's passkey";
    }
    const before = (await services.members.list()).find((member) => sameEmail(member.email, holder));
    return peopleChangeRefusal(caller, { email: holder, before });
};

// The owner sees everyone's, and whoever runs people and access everyone's but the owner's, since resetting a locked-out
// member is theirs to do; anyone else sees only their own.
const visiblePasskeys = async (services: PasskeyRoutesDeps, caller: Caller, all: readonly StoredCredential[]): Promise<StoredCredential[]> => {
    if (caller.tier === "owner") {
        return [...all];
    }
    const owner = await services.ownerEmail();
    const others = holdsRight(caller, "people");
    return all.filter(
        (credential) => sameEmail(credential.email, caller.email) || (others && (owner === undefined || !sameEmail(credential.email, owner))),
    );
};

const unspentRecovery = async (services: PasskeyRoutesDeps): Promise<number> =>
    (await services.passkeys.recovery()).filter((code) => code.usedAt === undefined).length;

// Whether removing `credential` would leave the owner with none while the policy still demands one.
const ownersLast = async (services: PasskeyRoutesDeps, credential: StoredCredential): Promise<boolean> => {
    const owner = await services.ownerEmail();
    if (owner === undefined || !sameEmail(credential.email, owner) || !(await services.passkeys.required())) {
        return false;
    }
    return (await services.passkeys.list()).filter((entry) => sameEmail(entry.email, owner)).length <= 1;
};

// The signed-in person a passkey route is for; `missing` is what a daemon with no sign-in, or a caller it cannot name, is told.
const signedIn = (services: PasskeyRoutesDeps, { identity }: OrpcContext, missing: string) => {
    if (services.auth === undefined || identity === undefined) {
        throw new ORPCError("NOT_FOUND", { message: missing });
    }
    return { auth: services.auth, identity };
};

// A ceremony's refusal, answered as `refused` answers it from a plain route.
const orCeremonyRefusal = async <T>(ceremony: () => Promise<T>): Promise<T> => {
    try {
        return await ceremony();
    } catch (error) {
        throw error instanceof PasskeyError ? new ORPCError("PASSKEY_REFUSED", { status: error.status, message: error.message }) : error;
    }
};

export const createPasskeysRoutes = (services: PasskeyRoutesDeps) => {
    const i = implement(passkeysContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async ({ context }) => {
            const { identity } = signedIn(services, context, "no verified identity to list passkeys for");
            const visible = await visiblePasskeys(services, identity, await services.passkeys.list());
            const required = await services.passkeys.required();
            return {
                passkeys: visible.map(summaryOf),
                required,
                ...(identity.tier === "owner" && required ? { recovery: { remaining: await unspentRecovery(services) } } : {}),
            };
        }),
        registerOptions: i.registerOptions.handler(({ context }) => {
            const { identity } = signedIn(services, context, "no verified identity to register a passkey for");
            return orCeremonyRefusal(() =>
                services.passkeyCeremonies.registrationOptions({ identity, origin: context.headers.get("origin") ?? undefined }),
            );
        }),
        register: i.register.handler(async ({ input, context }) => {
            const { auth, identity } = signedIn(services, context, "no verified identity to register a passkey for");
            const credential = await orCeremonyRefusal(() =>
                services.passkeyCeremonies.register({
                    identity,
                    origin: context.headers.get("origin") ?? undefined,
                    response: input.response,
                    label: input.label,
                }),
            );
            if (identity.methods.includes("passkey")) {
                return { passkey: summaryOf(credential) };
            }
            // The ceremony just proved possession under user verification: the session that asked is upgraded on the
            // spot, so the browser holds a passkey-proven credential without a second ceremony.
            const proof: Proof = { ...identity, methods: [...identity.methods, "passkey"], credentialId: credential.id };
            return { passkey: summaryOf(credential), session: sessionOf(await auth.mintSession(proof), identity.email) };
        }),
        remove: i.remove.handler(async ({ input, context }) => {
            const { auth, identity } = signedIn(services, context, "no verified identity");
            const credential = await services.passkeys.find(input.id);
            if (credential === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no such passkey" });
            }
            const other = sameEmail(credential.email, identity.email) ? undefined : await otherPasskeyRefusal(services, identity, credential.email);
            if (other !== undefined) {
                throw new ORPCError("FORBIDDEN", { message: other });
            }
            if (await ownersLast(services, credential)) {
                throw new ORPCError("CONFLICT", { message: "this is your last passkey; stop requiring a passkey before removing it" });
            }
            await services.passkeys.remove(credential.id);
            // Sessions from this passkey are refused per request from here on; the transports already open under them
            // are closed so a lost device's live streams end now, not at their next request.
            auth.connections.revoke(credential.email);
            services.wsTickets.revoke(credential.email);
            services.mediaTickets.revoke(credential.email);
            return { ok: true as const };
        }),
        setPolicy: i.setPolicy.handler(async ({ input, context }) => {
            await ensureOwner(services, context.headers);
            if (!input.required) {
                await services.passkeys.setRequired(false);
                await services.passkeys.setRecovery([]);
                return { required: false };
            }
            // The one guard against locking the owner out on the spot: the switch needs something to open the door.
            const owner = await services.ownerEmail();
            if (owner === undefined || !(await services.passkeys.list()).some((credential) => sameEmail(credential.email, owner))) {
                throw new ORPCError("CONFLICT", { message: "add a passkey of your own before requiring one" });
            }
            const { codes, hashes } = mintRecoveryCodes();
            await services.passkeys.setRequired(true);
            await services.passkeys.setRecovery(hashes);
            // Streams opened under a proof with no passkey would otherwise run on; closing them makes every browser
            // re-enter the authorizer, where the policy now asks.
            services.auth?.connections.revoke();
            services.wsTickets.revoke();
            services.mediaTickets.revoke();
            return { required: true, codes: [...codes] };
        }),
        // A fresh set of codes, the old ones forgotten.
        mintRecovery: i.mintRecovery.handler(async ({ context }) => {
            await ensureOwner(services, context.headers);
            if (!(await services.passkeys.required())) {
                throw new ORPCError("CONFLICT", { message: "recovery codes exist only while a passkey is required" });
            }
            const { codes, hashes } = mintRecoveryCodes();
            await services.passkeys.setRecovery(hashes);
            return { codes: [...codes] };
        }),
    };
};

// The anonymous doors: signing in with a passkey, and the owner's way back in with a recovery code.
export const passkeyRawRoutes = defineRawRoutes((services: PasskeyRoutesDeps) => ({
    "POST /system/passkeys/assert/options": async (c: Context<AppEnv>) => {
        if (services.auth === undefined) {
            return c.json({ error: "this daemon has no sign-in" }, 404);
        }
        try {
            return c.json(await services.passkeyCeremonies.authenticationOptions(c.req.header("origin")));
        } catch (error) {
            return refused(c, error);
        }
    },
    // A passkey assertion becomes a session.
    "POST /system/passkeys/assert": async (c: Context<AppEnv>) => {
        if (services.auth === undefined) {
            return c.json({ error: "this daemon has no sign-in" }, 404);
        }
        const request = await bodyOf(c, PasskeyAssertRequestSchema);
        if (request === undefined) {
            return c.json({ error: "a WebAuthn authentication response is required" }, 400);
        }
        let credential: StoredCredential;
        try {
            credential = await services.passkeyCeremonies.authenticate({ origin: c.req.header("origin"), response: request.response });
        } catch (error) {
            return refused(c, error);
        }
        const proof: Proof = {
            email: credential.email,
            ...(credential.name !== undefined ? { name: credential.name } : {}),
            ...(credential.picture !== undefined ? { picture: credential.picture } : {}),
            methods: ["passkey"],
            credentialId: credential.id,
        };
        // Named before the roster is asked, so a passkey refused for its holder is recorded against them too.
        noteAudit({ actor: { kind: "member", email: credential.email.toLowerCase(), role: "unverified" }, details: { method: "passkey" } });
        try {
            const caller = await services.auth.authorizeProven(proof);
            noteAudit({ actor: { kind: "member", email: caller.email.toLowerCase(), role: caller.tier } });
            return c.json(sessionOf(await services.auth.mintSession(caller), caller.email));
        } catch (error) {
            return denied(c, error);
        }
    },
    // The owner's Google proof plus one recovery code becomes a session.
    "POST /system/session/recover": async (c: Context<AppEnv>) => {
        if (services.auth === undefined) {
            return c.json({ error: "this daemon has no sign-in" }, 404);
        }
        const request = await bodyOf(c, PasskeyRecoverRequestSchema);
        if (request === undefined) {
            return c.json({ error: "a recovery code is required" }, 400);
        }
        try {
            const caller = await services.auth.authorizeRecovery(
                bearerFrom(c.req.header("authorization")),
                presentedBy((name) => c.req.header(name)),
            );
            noteAudit({ actor: { kind: "member", email: caller.email.toLowerCase(), role: caller.tier }, details: { method: "recovery" } });
            if (!(await services.passkeyCeremonies.spendRecoveryCode(request.code))) {
                return c.json({ error: "that recovery code is not one of yours, or was already used" }, 403);
            }
            const proof: Proof = { ...caller, methods: [...caller.methods, "recovery"] };
            return c.json({ ...sessionOf(await services.auth.mintSession(proof), caller.email), remaining: await unspentRecovery(services) });
        } catch (error) {
            if (error instanceof PasskeyError) {
                return refused(c, error);
            }
            return denied(c, error);
        }
    },
}));
