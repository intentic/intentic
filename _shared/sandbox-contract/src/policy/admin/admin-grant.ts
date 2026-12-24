import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import { type KeyringKeyPair, signPqWith, sigPqHolds } from "../keyring-seal.js";
import { KEYRING_SIG_PQ_RE } from "../../schemas/keyring.js";

/* A SANDBOX'S YES TO ONE COMMAND RUN AS ADMINISTRATOR (2026-11-23). run_command's `admin` runs a command through
   intentic-remoted's Windows service, which starts it with the signed-in person's administrator token and no UAC prompt.
   The service runs one only with a grant the sandbox signed once the owner's card was answered (or the conversation's
   auto-approve mark answered it), checked against the sandbox signing keys pinned when the service was installed with an
   administrator's yes: a program of the person's can reach the service's pipe, but cannot sign a grant, so the service
   is no silent way to administrator for anything else on that computer.

   The key is the sandbox's keyring signing pair (secrets/device/keyring-keys.ts, published at GET /keyring/keys), under
   a domain of its own so a keyring grant can never be read as this one, or this one as a keyring grant. The grant names
   the command by its SHA-256 alone; the service also holds the PowerShell invocation around it to the one the machine
   agent makes, so nothing else rides on it. One use (its nonce), five minutes at most. intentic-remoted's
   `src/service/admin.blood` verifies exactly these bytes.

   (2026-12-01) Every grant also carries the sandbox's hsig/1 signature over the same payload (`sigPq`, Ed25519 and
   ML-DSA-87 under the domain `admin-run-grant`), by the signing pair's post-quantum half (`signPq` at GET /keyring/keys).
   A service from before ignores the field (its envelope reads only `payload` and `sig`). One installed with that key
   pinned too (`--trust-pq`) refuses a grant whose `sigPq` is missing or does not verify: the no-downgrade rule of
   policy/keyring-seal.ts, kept in admin.blood `verify_grant` and in `adminGrantHolds` below. */

export const ADMIN_GRANT_DOMAIN = "intentic-admin-run/grant/v1\0";
// The hsig/1 domain of a grant's `sigPq`.
export const ADMIN_GRANT_PQ_DOMAIN = "admin-run-grant";
export const ADMIN_GRANT_TTL_MS = 5 * 60_000;

const BASE64URL = /^[A-Za-z0-9_-]+$/u;

export const AdminRunGrantSchema = z.object({
    kind: z.literal("admin-run"),
    commandSha256: z.string().regex(/^[0-9a-f]{64}$/u).describe("The command's SHA-256, lowercase hex, over its UTF-8 text."),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/u).describe("16 random bytes, base64url: a grant runs once."),
    issuedAt: z.int(),
    expiresAt: z.int(),
});
export type AdminRunGrant = z.infer<typeof AdminRunGrantSchema>;

export const SignedAdminRunGrantSchema = z.object({
    payload: z.string().regex(BASE64URL).max(4096).describe("The grant's JSON, base64url."),
    sig: z.string().regex(/^[A-Za-z0-9_-]{86}$/u).describe("The sandbox's Ed25519 signature over the domain and the payload, base64url."),
    sigPq: z
        .string()
        .regex(KEYRING_SIG_PQ_RE)
        .optional()
        .describe("The sandbox's hsig/1 signature over the payload (domain `admin-run-grant`), base64url. Required by a service that pinned the sandbox's `signPq`."),
});
export type SignedAdminRunGrant = z.infer<typeof SignedAdminRunGrantSchema>;

/** The command's digest a grant names. Pure. */
export const commandSha256 = (command: string): string => createHash("sha256").update(command, "utf8").digest("hex");

const signedBytes = (payload: Buffer): Buffer => Buffer.concat([Buffer.from(ADMIN_GRANT_DOMAIN, "utf8"), payload]);

/** Signs a grant for `command` with the sandbox's signing pair, living `ttlMs` from `nowMs`: Ed25519, and hsig/1 too when the pair has its post-quantum half. */
export const signAdminGrant = (pair: KeyringKeyPair, command: string, nonce: string, nowMs: number, ttlMs: number = ADMIN_GRANT_TTL_MS): SignedAdminRunGrant => {
    if (ttlMs <= 0 || ttlMs > ADMIN_GRANT_TTL_MS) {
        throw new Error(`an administrator grant lives at most ${String(ADMIN_GRANT_TTL_MS / 1000)} s`);
    }
    const body = AdminRunGrantSchema.parse({ kind: "admin-run", commandSha256: commandSha256(command), nonce, issuedAt: nowMs, expiresAt: nowMs + ttlMs });
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", x: pair.publicKey, d: pair.privateKey }, format: "jwk" });
    // allow(crypto-primitives): the Ed25519 sig every administrator grant carries, which a service pinned before 2026-12-01 verifies alone; sigPq rides beside it
    const signed = { payload: payload.toString("base64url"), sig: sign(null, signedBytes(payload), key).toString("base64url") };
    const sigPq = signPqWith(pair, ADMIN_GRANT_PQ_DOMAIN, payload);
    return sigPq === undefined ? signed : { ...signed, sigPq };
};

/**
 * Whether `signed` is the holder of `publicKey`'s grant for `command`, live at `nowMs`; with `publicKeyPq` (the hsig/1 key
 * a service pinned beside it) only when its `sigPq` verifies under that key too. The service's own check, for tests and tools.
 */
export const adminGrantHolds = (publicKey: string, signed: SignedAdminRunGrant, command: string, nowMs: number, publicKeyPq?: string): boolean => {
    const payload = Buffer.from(signed.payload, "base64url");
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
    // allow(crypto-primitives): the Ed25519 sig first; sigPq must verify too once the service pinned a post-quantum key (rule (d))
    if (!verify(null, signedBytes(payload), key, Buffer.from(signed.sig, "base64url"))) {
        return false;
    }
    if (publicKeyPq !== undefined && (signed.sigPq === undefined || !sigPqHolds(publicKeyPq, ADMIN_GRANT_PQ_DOMAIN, payload, signed.sigPq))) {
        return false;
    }
    const grant = AdminRunGrantSchema.safeParse(JSON.parse(payload.toString("utf8")));
    return (
        grant.success &&
        grant.data.commandSha256 === commandSha256(command) &&
        grant.data.expiresAt > grant.data.issuedAt &&
        grant.data.expiresAt - grant.data.issuedAt <= ADMIN_GRANT_TTL_MS &&
        nowMs <= grant.data.expiresAt
    );
};
