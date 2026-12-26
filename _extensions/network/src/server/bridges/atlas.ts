import { createHash } from "node:crypto";
import { blake3 } from "@noble/hashes/blake3.js";
// allow(crypto-primitives): verifies Atlas records as the Atlas network signs them (Falcon-1024); nothing of ours is signed with it
import { falcon1024 } from "@noble/post-quantum/falcon.js";
import { stringify } from "safe-stable-stringify";
import { z } from "zod";
import { RecordTypeSchema, type BridgeItem, type Proof } from "../records.js";
import { hostOf, isoDate, recordOf, webUrl } from "./normalize.js";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
// An envelope's `data` exactly as it arrived: what the hash and the signature are over, never reshaped.
type AtlasJson = { readonly [key: string]: z.core.util.JSONType };
const AtlasJsonSchema = z.record(z.string(), z.json());

const stableJson = (data: AtlasJson): string => {
    const encoded = stringify(data);
    if (encoded === undefined) {throw new Error("Atlas data is not JSON");}
    return encoded;
};
// 2026-11-28: the docs name a SHA-256 CID but do not pin the codec or JSON encoding. Keep this assumption isolated.
const contentCid = (data: AtlasJson): string => {
    const bytes = Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash("sha256").update(stableJson(data)).digest()]);
    let accumulator = 0;
    let bits = 0;
    let text = "b";
    for (const byte of bytes) {
        accumulator = (accumulator << 8) | byte;
        bits += 8;
        while (bits >= 5) { bits -= 5; text += BASE32[(accumulator >>> bits) & 31]; }
    }
    if (bits) {text += BASE32[(accumulator << (5 - bits)) & 31];}
    return text;
};
// Schema.org names a picture by its address or as an ImageObject; either reads as the address. Anything else is no picture,
// never a failed read.
const ImageRefSchema = z.union([z.string(), z.looseObject({ url: z.string().optional(), contentUrl: z.string().optional() }).transform((image) => image.url ?? image.contentUrl)]).optional().catch(undefined);
const AtlasDataSchema = z.looseObject({
    "@type": z.string().optional(), headline: z.string().optional(), name: z.string().optional(), text: z.string().optional(), articleBody: z.string().optional(),
    url: z.string().optional(), datePublished: z.string().optional(), inLanguage: z.string().optional(),
    author: z.looseObject({ "@type": z.string().optional(), name: z.string().optional(), url: z.string().optional(), identifier: z.string().optional(), PublicKey: z.string().optional(), image: ImageRefSchema }).optional(),
    publisher: z.looseObject({ name: z.string(), url: z.string().optional(), logo: ImageRefSchema }).optional().catch(undefined),
    // Schema.org allows one value or many; read both as a list.
    keywords: z.union([z.array(z.string()), z.string().transform((value) => [value])]).optional(),
    image: z.union([z.array(z.string()), z.string().transform((value) => [value])]).optional(),
});
export const AtlasEnvelopeSchema = z.looseObject({
    signature: z.string().max(8192), data: AtlasJsonSchema,
    author: z.object({ PublicKey: z.string().max(4096) }).optional(), contentHash: z.string().optional(),
    encryptedData: z.null().optional(), encryptionNonce: z.null().optional(), expiresAt: z.null().optional(), kemCiphertext: z.null().optional(), recipientHash: z.null().optional(),
});
export type AtlasEnvelope = z.infer<typeof AtlasEnvelopeSchema>;
export const atlasHash = (data: AtlasJson, publicKey: string): Uint8Array => blake3(new TextEncoder().encode(stableJson({
    author: { PublicKey: publicKey }, contentHash: contentCid(data), data, encryptedData: null, encryptionNonce: null, expiresAt: null, kemCiphertext: null, recipientHash: null,
})));
const base64 = (value: string): Uint8Array => {
    const bytes = Buffer.from(value, "base64");
    if (bytes.toString("base64") !== value) {throw new Error("Noncanonical base64");}
    return bytes;
};
// The two checks apart: the content CID the envelope names (when it names one) is its data's, and the Falcon-1024
// signature is the key's over the envelope's BLAKE3 hash.
interface AtlasChecks { readonly hash: boolean; readonly signature: boolean }
export const checkAtlas = (envelope: AtlasEnvelope, publicKey: string): AtlasChecks => {
    const hash = !envelope.contentHash || envelope.contentHash === contentCid(envelope.data);
    try { return { hash, signature: falcon1024.verify(base64(envelope.signature), atlasHash(envelope.data, publicKey), base64(publicKey)) }; }
    // allow(silent-catch): a key or signature of the wrong length throws in the library; it verifies nothing
    catch { return { hash, signature: false }; }
};
// Why an envelope does not verify, or undefined when it does.
export const atlasProblem = (publicKey: string, { hash, signature }: AtlasChecks): string | undefined => {
    if (!publicKey) {return "the envelope names no key";}
    if (!hash) {return "the envelope's content hash is not its data's: it was altered";}
    return signature ? undefined : "the signature does not verify against the envelope's key";
};

const proofOf = (envelope: AtlasEnvelope, publicKey: string, hash: string, registry: string): Proof => {
    const checks = checkAtlas(envelope, publicKey);
    const detail = atlasProblem(publicKey, checks);
    return {
        status: detail === undefined ? "verified" : "failed", scheme: "atlas-falcon1024", signer: publicKey || undefined,
        binding: publicKey ? { kind: "key", value: publicKey, verified: true } : undefined, via: hostOf(registry),
        checks: [{ check: "content-hash", ok: checks.hash, value: hash }, { check: "signature", ok: checks.signature, value: publicKey || undefined }], detail,
    };
};

type AtlasData = z.infer<typeof AtlasDataSchema>;
const authorOf = (author: AtlasData["author"]) => (author
    ? { "@type": author["@type"] === "Organization" ? "Organization" as const : "Person" as const, name: author.name ?? "", url: webUrl(author.url), identifier: author.identifier, image: webUrl(author.image) }
    : undefined);
const publisherOf = (publisher: AtlasData["publisher"]) => (publisher ? { "@type": "Organization" as const, name: publisher.name, url: webUrl(publisher.url), logo: webUrl(publisher.logo) } : undefined);

const itemOf = (original: z.core.util.JSONType, registry: string): BridgeItem => {
    const envelope = AtlasEnvelopeSchema.parse(original);
    // The view reshapes (one keyword read as a list); the hash stays over the data as it arrived.
    const data = AtlasDataSchema.parse(envelope.data);
    const publicKey = envelope.author?.PublicKey ?? data.author?.PublicKey ?? "";
    const hash = Buffer.from(atlasHash(envelope.data, publicKey)).toString("hex");
    const url = webUrl(data.url);
    const type = RecordTypeSchema.safeParse(data["@type"]);
    return { nativeId: hash, nativeUrl: url, proof: proofOf(envelope, publicKey, hash, registry), original, record: recordOf("atlas", {
        "@type": type.success ? type.data : "CreativeWork", headline: data.headline ?? data.name ?? "", text: data.text, articleBody: data.articleBody, url,
        datePublished: isoDate(data.datePublished), inLanguage: data.inLanguage, author: authorOf(data.author), publisher: publisherOf(data.publisher),
        isBasedOn: [registry, hash], keywords: data.keywords ?? [], image: (data.image ?? []).filter((value) => webUrl(value)),
    }) };
};

// The registry's answer: a list of envelopes, bare or under `envelopes`. Each is kept verbatim as its item's original.
export const parseAtlas = (body: string, registry: string): BridgeItem[] => {
    const envelopes = z.union([z.array(z.json()), z.object({ envelopes: z.array(z.json()) }).transform((value) => value.envelopes)]).parse(JSON.parse(body));
    return envelopes.slice(0, 100).map((original) => itemOf(original, registry));
};
