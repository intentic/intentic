import { createHash } from "node:crypto";
// allow(crypto-primitives): verifies nostr events as NIP-01 fixes them (BIP-340 Schnorr over secp256k1); nothing of ours is signed with it
import { schnorr } from "@noble/curves/secp256k1.js";
import { z } from "zod";
import type { BridgeItem, Media, Proof } from "../records.js";
import { hostOf, isoDate, recordOf, webUrl } from "./normalize.js";

const HEX = /^[0-9a-f]{64}$/u;
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
export const nostrAuthor = (value: string): string => {
    if (HEX.test(value)) {return value;}
    if (value !== value.toLowerCase() && value !== value.toUpperCase()) {throw new Error("Mixed-case npub");}
    const normalized = value.toLowerCase();
    if (!normalized.startsWith("npub1") || normalized.length !== 63) {throw new Error("Expected a hex public key or npub");}
    const words = Array.from(normalized.slice(5), (char) => BECH32.indexOf(char));
    if (words.some((word) => word < 0)) {throw new Error("Invalid npub character");}
    const hrp = [..."npub"].map((char) => char.charCodeAt(0));
    let check = 1;
    for (const word of [...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...words]) {
        const top = check >>> 25;
        check = ((check & 0x1ffffff) << 5) ^ word;
        for (const [i, generator] of [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].entries()) {if ((top >>> i) & 1) {check ^= generator;}}
    }
    if (check !== 1) {throw new Error("Invalid npub checksum");}
    const bytes: number[] = [];
    let accumulator = 0;
    let bits = 0;
    for (const word of words.slice(0, -6)) {
        accumulator = (accumulator << 5) | word;
        bits += 5;
        if (bits >= 8) { bits -= 8; bytes.push((accumulator >>> bits) & 255); }
    }
    if (bytes.length !== 32 || (accumulator & ((1 << bits) - 1)) !== 0) {throw new Error("Invalid npub padding");}
    return Buffer.from(bytes).toString("hex");
};
export const NostrEventSchema = z.object({
    id: z.string().regex(HEX), pubkey: z.string().regex(HEX), created_at: z.number().int().min(0).max(8640000000000),
    kind: z.union([z.literal(1), z.literal(30023)]), tags: z.array(z.array(z.string().max(4096)).max(20)).max(2000),
    content: z.string().max(100000), sig: z.string().regex(/^[0-9a-f]{128}$/u),
});
export type NostrEvent = z.infer<typeof NostrEventSchema>;
// An event of any kind: NIP-01 serializes and signs them all the same way, whichever the feed shows.
export type SignedNostr = Omit<NostrEvent, "kind"> & { readonly kind: number };
const nostrEventId = (event: Omit<SignedNostr, "id" | "sig">): string => createHash("sha256").update(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])).digest("hex");
// The two checks NIP-01 makes, apart: the id is the SHA-256 of the serialized event, and the signature is the key's over that id.
interface NostrChecks { readonly hash: boolean; readonly signature: boolean }
export const checkNostr = (event: SignedNostr): NostrChecks => {
    const hash = nostrEventId(event) === event.id;
    try { return { hash, signature: schnorr.verify(Buffer.from(event.sig, "hex"), Buffer.from(event.id, "hex"), Buffer.from(event.pubkey, "hex")) }; }
    // allow(silent-catch): a malformed key or signature throws in the library; it verifies nothing
    catch { return { hash, signature: false }; }
};
// Why an event does not verify, or undefined when it does.
export const nostrProblem = ({ hash, signature }: NostrChecks): string | undefined =>
    hash ? (signature ? undefined : "the signature does not verify against the event's key") : "the event's id is not the hash of its content: it was altered";

const IMAGE_URL = /^https?:\/\/\S+\.(?:jpe?g|png|gif|webp)(?:\?\S*)?$/iu;
// A note's picture addresses become its media, out of its text, as clients show them.
interface NoteBody { readonly text: string; readonly media: Media[] }
const imagesIn = (content: string): NoteBody => {
    const media: Media[] = [];
    // Each address goes with the spaces before it, so the words around it close up as they were written.
    const text = content.replaceAll(/[ \t]*(\S+)/gu, (whole, token: string) => {
        const url = IMAGE_URL.test(token) ? webUrl(token) : undefined;
        if (url === undefined || media.length >= 10) {return whole;}
        if (!media.some((item) => item.contentUrl === url)) {media.push({ "@type": "ImageObject", contentUrl: url });}
        return "";
    });
    return { text: text.trim(), media };
};

const proofOf = (event: NostrEvent, relay: string): Proof => {
    const checks = checkNostr(event);
    const detail = nostrProblem(checks);
    return {
        status: detail === undefined ? "verified" : "failed", scheme: "nostr-schnorr", signer: event.pubkey,
        // The key is the identity this source follows: the relay was asked for this key's events only.
        binding: { kind: "key", value: event.pubkey, verified: true }, via: hostOf(relay),
        checks: [{ check: "content-hash", ok: checks.hash, value: event.id }, { check: "signature", ok: checks.signature, value: event.pubkey }], detail,
    };
};

export const parseNostr = (event: NostrEvent, relay: string): BridgeItem => {
    const tag = (name: string) => event.tags.find((entry) => entry[0] === name)?.[1];
    const url = webUrl(tag("r"));
    const note: NoteBody = event.kind === 1 ? imagesIn(event.content) : { text: event.content, media: [] };
    return { nativeId: event.id, nativeUrl: url, proof: proofOf(event, relay), original: event, record: recordOf("nostr", {
        "@type": event.kind === 1 ? "SocialMediaPosting" : "Article", headline: tag("title") ?? note.text.slice(0, 160),
        ...(event.kind === 1 ? { text: note.text } : { articleBody: event.content }), url,
        datePublished: isoDate(event.created_at * 1000), author: { "@type": "Person", name: event.pubkey, identifier: event.pubkey },
        isBasedOn: [relay, `nostr:${event.id}`], keywords: event.tags.filter((entry) => entry[0] === "t").flatMap((entry) => entry[1] ? [entry[1]] : []),
        image: webUrl(tag("image")) ? [webUrl(tag("image"))!] : [], associatedMedia: note.media,
        // NIP-36: the author asked for the note to be shown behind a warning.
        contentRating: event.tags.some((entry) => entry[0] === "content-warning") ? "sensitive" : undefined,
    }) };
};
