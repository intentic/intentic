import { createHash, createHmac, hkdfSync } from "node:crypto";
import type { Config } from "../config.js";

/* THIS PLATFORM'S KEY TO A GATED SHARE'S PASSES (@intentic/api-contract/share-host mints and opens them): SHARE_PASS_SECRET,
 * or a key derived from BETTER_AUTH_SECRET when that is unset, as the identity key falls back (sign-in.ts). */

const PASS_KEY_LABEL = `intentic-share/1 pass`;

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

/* A sign-in code, kept only as an HMAC under the pass key, bound to its share and address. */
export const shareCodeHash = (key: Buffer, shareId: string, email: string, code: string): string =>
    createHmac(`sha256`, key).update(`share-code\0${shareId}\0${email}\0${code}`).digest(`hex`);

export const invitedVisitorKey = (email: string): string => `e:${email}`;
