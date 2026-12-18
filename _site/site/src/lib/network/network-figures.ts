// The numbers /docs/network/ draws, worked out from intentic-network/4's own rules (_shared/network-protocol/README.md)
// rather than typed: a record's hash, what a like weighs, an author's and a key's id, a removed key's cut-off, each
// holder's coverage and their ranking, and the key a like lands on. Pure, so the figures and their tests read the
// same values; the words come from @intentic/site-content/network.
import { createHash } from "node:crypto";

/** The JSON these figures hash: strings, numbers, arrays and objects. */
export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** RFC 8785 for that JSON: keys sorted at every depth, no whitespace. */
export const canonical = (value: Json): string => {
    if (Array.isArray(value)) {
        return `[${value.map(canonical).join(",")}]`;
    }
    if (value instanceof Object) {
        const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`).join(",")}}`;
    }
    return JSON.stringify(value);
};

const sha256 = (data: string | Uint8Array): Buffer => createHash("sha256").update(data).digest();

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** RFC 4648 base32, lowercase, unpadded. */
export const base32 = (bytes: Uint8Array): string => {
    let out = "";
    let bits = 0;
    let value = 0;
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += BASE32[(value >> bits) & 31];
        }
        value &= (1 << bits) - 1;
    }
    return bits > 0 ? out + BASE32[(value << (5 - bits)) & 31] : out;
};

/** An hsig/1 public key is 2624 bytes; these stand-in keys let the figures use the real hash rules. */
const keyBytesOf = (seed: string): Buffer => Buffer.alloc(2624, seed);

/** A key id is `ik` + base32(SHA-256(domain ‖ key)). */
export const keyIdOf = (seed: string): string =>
    `ik${base32(sha256(Buffer.concat([Buffer.from("intentic-network/4 key hsig/1\n"), keyBytesOf(seed)])))}`;

/** An author id is `ia` + base32(SHA-256(domain ‖ canonical inception statement without its signature)). */
export const authorIdOf = (seed: string): string => {
    const inception = { v: 4, op: "inception", key: { hsig: keyBytesOf(seed).toString("base64url") }, at: "2026-12-05T10:00:00.000Z" };
    return `ia${base32(sha256(Buffer.concat([Buffer.from("intentic-network/4 author\n"), Buffer.from(canonical(inception))])))}`;
};

/** A size as the figures print it: bytes under a kilobyte, else kilobytes to one place. */
export const sizeText = (bytes: number): string => (bytes >= 1000 ? `${(bytes / 1000).toFixed(1)} KB` : `${bytes} B`);

/** The head's `body`: a record's hash, shortened for the page. */
export const bodyHashOf = (record: Json): string => `${sha256(canonical(record)).toString("hex").slice(0, 8)}…`;

export interface WeighRow {
    readonly name: string;
    readonly bytes: number;
    /** Part of the envelope it is: the record and its head, against the signature that is the rest. */
    readonly part: "carried" | "signature";
    readonly note?: string;
    /** Its length as a share of the signature's, the longest bar. */
    readonly share: number;
}

/** What a like weighs: the like itself, its head and its signature, each in bytes on the wire. */
export const likeWeights = (names: {
    record: string;
    head: string;
    signature: string;
    signatureNote: string;
    signatureBytes: number;
}): readonly WeighRow[] => {
    const author = authorIdOf("Ada");
    const like = { "@context": "https://schema.org", "@type": "LikeAction", object: { "@id": `inp://${author}/SocialMediaPosting/3m2k7xq4vb2aa` } };
    const head = {
        v: 4,
        author,
        signer: keyIdOf("Ada's sandbox"),
        n: 43,
        at: "2026-12-05T10:12:00.000Z",
        body: sha256(canonical(like)).toString("hex"),
    };
    const rows = [
        { name: names.record, bytes: Buffer.byteLength(canonical(like)), part: "carried" as const },
        { name: names.head, bytes: Buffer.byteLength(canonical(head)), part: "carried" as const },
        { name: names.signature, bytes: names.signatureBytes, part: "signature" as const, note: names.signatureNote },
    ];
    return rows.map((row) => ({ ...row, share: row.bytes / names.signatureBytes }));
};

/** What a removed key signed, by count: everything up to the removal's bound stands, the rest is void. */
export const cutoffCells = (upTo: number, signed: number): readonly ("kept" | "void")[] =>
    Array.from({ length: signed }, (_, index) => (index + 1 <= upTo ? "kept" : "void"));

export type CountCell = "held" | "gap" | "husk";

export interface HolderCoverage {
    readonly name: string;
    readonly cells: readonly CountCell[];
    readonly held: number;
    readonly ratio: number;
}

export interface Coverage {
    readonly holders: readonly HolderCoverage[];
    /** Every holder's counts together: what a reader following the author ends up with. */
    readonly merged: readonly CountCell[];
    /** By coverage, then by envelopes held, then by name, as the protocol ranks holders. */
    readonly ranked: readonly HolderCoverage[];
}

/** Each holder's counts of one device key, merged, and ranked by coverage. A husk (content dropped, signed head kept) counts as held. */
export const coverageOf = (counts: {
    max: number;
    husks: readonly number[];
    holders: readonly { name: string; held: readonly (readonly [number, number])[] }[];
}): Coverage => {
    const range = Array.from({ length: counts.max }, (_, index) => index + 1);
    const holds = (held: readonly (readonly [number, number])[], n: number): boolean => held.some(([from, to]) => n >= from && n <= to);
    const cellOf = (held: boolean, n: number): CountCell => (!held ? "gap" : counts.husks.includes(n) ? "husk" : "held");
    const holders = counts.holders.map((holder) => {
        const flags = range.map((n) => holds(holder.held, n));
        const held = flags.filter(Boolean).length;
        return { name: holder.name, cells: flags.map((flag, index) => cellOf(flag, index + 1)), held, ratio: held / counts.max };
    });
    const merged = range.map((n) =>
        cellOf(
            counts.holders.some((holder) => holds(holder.held, n)),
            n,
        ),
    );
    const ranked = [...holders].sort((a, b) => b.ratio - a.ratio || b.held - a.held || a.name.localeCompare(b.name));
    return { holders, merged, ranked };
};

/** A share as a whole percentage. */
export const percent = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/** A like's record key: the first 128 bits of SHA-256 over its target's URI, so a second like lands on the first. */
export const onceKeyOf = (target: string): string => `LikeAction/${sha256(target).toString("hex").slice(0, 32)}`;
