import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";

// A Nostr event signed as NIP-01 says, under a key made from `seed`.
export const signNostr = <K extends number>(
    kind: K,
    content: string,
    { seed = 5, tags = [], at = 1_795_800_000 }: { readonly seed?: number; readonly tags?: string[][]; readonly at?: number } = {},
) => {
    const secret = new Uint8Array(32).fill(seed);
    const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
    const id = createHash(`sha256`)
        .update(JSON.stringify([0, pubkey, at, kind, tags, content]))
        .digest(`hex`);
    return { pubkey, created_at: at, kind, tags, content, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) };
};
