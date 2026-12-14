import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.js";
import { HOUR_MS } from "../durations.js";

/* WHAT A GATED SHARE'S BLOBS ARE FETCHED WITH: a pass the platform signed once a visitor passed the gate (the password's
 * check, or a sign-in as an invited address), good for one share and twelve hours. HMAC-SHA256 under SHARE_PASS_SECRET,
 * or a key derived from BETTER_AUTH_SECRET when that is unset, as the identity key falls back (sign-in.ts). A pass names
 * what it was won against: a password share's pass carries a prefix of the check's digest, so a new password ends every
 * pass made under the old one; an invite share's carries the address, which must still be invited when it is used.
 *
 *   isp1.<base64url JSON { s: share id, t: digest prefix | "invite", e?: address, x: expiry ms }>.<base64url HMAC> */

const SHARE_PASS_TTL_MS = 12 * HOUR_MS;

const PREFIX = `isp1`;
const PASS_KEY_LABEL = `intentic-share/1 pass`;

const ClaimSchema = z.object({ s: z.string(), t: z.string(), e: z.string().optional(), x: z.number().int() });
type PassClaim = z.infer<typeof ClaimSchema>;

const keys = new Map<string, Buffer>();
// The pass key: its own secret, or one derived from the auth secret, which every replica shares.
export const sharePassKeyOf = (config: Pick<Config, "share" | "betterAuth">): Buffer => {
    const source = config.share.passSecret === `` ? `derived:${config.betterAuth.secret}` : `own:${config.share.passSecret}`;
    const held = keys.get(source);
    if (held !== undefined) {
        return held;
    }
    const key =
        config.share.passSecret === ``
            ? Buffer.from(hkdfSync(`sha256`, config.betterAuth.secret, ``, PASS_KEY_LABEL, 32))
            : createHash(`sha256`).update(PASS_KEY_LABEL).update(`\0`).update(config.share.passSecret).digest();
    keys.set(source, key);
    return key;
};

const mac = (key: Buffer, text: string): Buffer => createHmac(`sha256`, key).update(text).digest();

// What a share's passes are bound to besides its id.
export interface PassBinding {
    readonly accessKind: string;
    readonly passwordDigest: string | null;
}

const tagOf = (share: PassBinding): string => (share.accessKind === `password` ? (share.passwordDigest ?? ``).slice(0, 16) : share.accessKind);

// A minted pass and when it stops opening.
export interface MintedPass {
    readonly pass: string;
    readonly expiresAt: number;
}

export const mintSharePass = (key: Buffer, share: PassBinding & { readonly id: string }, email: string | undefined, now: Date): MintedPass => {
    const claim: PassClaim = { s: share.id, t: tagOf(share), x: now.getTime() + SHARE_PASS_TTL_MS };
    if (email !== undefined) {
        claim.e = email;
    }
    const body = `${PREFIX}.${Buffer.from(JSON.stringify(claim)).toString(`base64url`)}`;
    return { pass: `${body}.${mac(key, body).toString(`base64url`)}`, expiresAt: claim.x };
};

// What a pass presented for `share` proves: the address it was won with (or null for a password pass), or undefined
// when it is not a live pass for this share as it stands.
export interface OpenedPass {
    readonly email: string | null;
}

export const openSharePass = (key: Buffer, share: PassBinding & { readonly id: string }, pass: string, now: Date): OpenedPass | undefined => {
    const parts = pass.split(`.`);
    if (parts.length !== 3 || parts[0] !== PREFIX) {
        return undefined;
    }
    const body = `${parts[0]}.${parts[1]}`;
    const presented = Buffer.from(parts[2] ?? ``, `base64url`);
    const expected = mac(key, body);
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
        return undefined;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(Buffer.from(parts[1] ?? ``, `base64url`).toString(`utf8`));
    } catch {
        // allow(silent-catch): a signed body that is not JSON was never minted here; the pass is refused.
        return undefined;
    }
    const claim = ClaimSchema.safeParse(raw);
    if (!claim.success || claim.data.s !== share.id || claim.data.t !== tagOf(share) || claim.data.x <= now.getTime()) {
        return undefined;
    }
    return { email: claim.data.e ?? null };
};

// The pass an `authorization: Bearer <pass>` header carries.
export const bearerOf = (header: string | undefined): string | undefined => {
    const match = /^Bearer\s+(\S+)$/iu.exec(header?.trim() ?? ``);
    return match?.[1];
};

/* A sign-in code, kept only as an HMAC under the pass key, bound to its share and address. */
export const shareCodeHash = (key: Buffer, shareId: string, email: string, code: string): string =>
    mac(key, `share-code\0${shareId}\0${email}\0${code}`).toString(`hex`);

export const sameHex = (left: string, right: string): boolean => {
    const a = Buffer.from(left, `hex`);
    const b = Buffer.from(right, `hex`);
    return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
};

/* An anonymous visitor: a keyed hash of the client's address and user agent under the day's salt, never the address. */
export const anonymousVisitorKey = (salt: string, ip: string | undefined, userAgent: string | undefined): string =>
    `v:${createHmac(`sha256`, salt)
        .update(`${ip ?? ``}\n${userAgent ?? ``}`)
        .digest(`hex`)
        .slice(0, 32)}`;

export const invitedVisitorKey = (email: string): string => `e:${email}`;

// A client, as the rate limits count it: a digest of its address, so the allowance table keeps none.
export const clientKeyOf = (ip: string | undefined): string => createHash(`sha256`).update(`share-client\0${ip ?? `unknown`}`).digest(`hex`).slice(0, 32);
