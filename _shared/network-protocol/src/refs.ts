import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { fromBase64, fromHex, HEX32, toBase64, toHex } from "./bytes.js";
import { AUTHOR_ID } from "./author-id.js";
import { parseRecordKey } from "./record-key.js";

/* HOW ONE RECORD POINTS AT ANOTHER (intentic-network/4). A reference is written in the record itself, inside what the
   author signed, as schema.org writes a link to a thing it does not embed: `{ "@id": "<uri>" }`. Atlas kept its links
   (`linksTo`) beside the signed envelope, so a registry could add or drop them; here they are part of the record.

   The `inp:` URIs name authors by their author id, never by a host:
   - `inp://<author id>`                    an author: what a follow or a mention names;
   - `inp://<author id>/<envelope id>`      one envelope exactly: its id is the hash of what was signed, so the reference
                                            cannot be pointed at another version (ATProto's uri + cid in one);
   - `inp://<author id>/<Type>/<rkey>`      a record by key, whatever its latest version: weaker, for a profile. The key
                                            is the one the record's own data derives (`keyOf` in records.ts).
   A DeleteAction names what its author takes down with the last two: a record by key, or one envelope.
   Other networks are referenced by their own URIs, so a comment or a like can be about a bridged post too:
   `at://<did>/<collection>/<rkey>` (with the record's CID beside it, `{ "@id", "cid" }`), `nostr:<event id hex>`, and
   any `https://` address. An index keys what points at a thing by the reference's URI as `formatReference` spells it.

   And bytes of any size, by what they are rather than where: `ni:///sha-256;<base64url>` (RFC 6920 named information),
   a blob any holder may store and serve, which its reader checks by hashing.

   The strict log's forms (`inp://<host>…`, intentic-network/2) are read by log-refs.ts, for the parked ledger. */

export type Reference =
    | { readonly kind: "author"; readonly author: string }
    | { readonly kind: "envelope"; readonly author: string; readonly id: string }
    | { readonly kind: "record"; readonly author: string; readonly key: string }
    | ExternalRef;

// The forms both versions share: other networks, the web, and blobs.
export type ExternalRef =
    | { readonly kind: "at"; readonly uri: string; readonly cid?: string | undefined }
    | { readonly kind: "nostr"; readonly id: string }
    | { readonly kind: "web"; readonly url: string }
    | { readonly kind: "blob"; readonly sha256: string };

export const URI_MAX = 2048;
const AT_URI = /^at:\/\/[A-Za-z0-9:._%-]{1,256}(?:\/[A-Za-z0-9.-]{1,128}(?:\/[A-Za-z0-9._~:-]{1,512})?)?$/u;
const CID = /^b[a-z2-7]{20,120}$/u;
const NOSTR = /^nostr:([0-9a-f]{64})$/u;
const BLOB = /^ni:\/\/\/sha-256;([A-Za-z0-9_-]{43})$/u;

const base64UrlToHex = (text: string): string | undefined => {
    const bytes = fromBase64(`${text.replaceAll("-", "+").replaceAll("_", "/")}=`);
    return bytes?.length === 32 ? toHex(bytes) : undefined;
};
const hexToBase64Url = (hex: string): string => toBase64(fromHex(hex) ?? new Uint8Array()).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");

const webUrl = (text: string): string | undefined => {
    if (!URL.canParse(text)) {
        return undefined;
    }
    const url = new URL(text);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : undefined;
};

// A reference to another network, the web or a blob, or undefined.
export const parseExternal = (uri: string, cid?: string): ExternalRef | undefined => {
    if (uri.length > URI_MAX || uri.startsWith("inp://")) {
        return undefined;
    }
    if (uri.startsWith("at://")) {
        return AT_URI.test(uri) && (cid === undefined || CID.test(cid)) ? { kind: "at", uri, cid } : undefined;
    }
    const blob = BLOB.exec(uri);
    if (blob?.[1] !== undefined) {
        const sha = base64UrlToHex(blob[1]);
        return sha === undefined ? undefined : { kind: "blob", sha256: sha };
    }
    const nostr = NOSTR.exec(uri);
    if (nostr?.[1] !== undefined) {
        return { kind: "nostr", id: nostr[1] };
    }
    const url = webUrl(uri);
    return url === undefined ? undefined : { kind: "web", url };
};

export const formatExternal = (ref: ExternalRef): string => {
    switch (ref.kind) {
        case "at":
            return ref.uri;
        case "nostr":
            return `nostr:${ref.id}`;
        case "web":
            return ref.url;
        case "blob":
            return `ni:///sha-256;${hexToBase64Url(ref.sha256)}`;
    }
};

// The name of a blob: SHA-256 of its bytes, as an ni: URI.
export const blobUri = (bytes: Uint8Array): string => formatExternal({ kind: "blob", sha256: toHex(sha256(bytes)) });

const parseInp = (uri: string): Reference | undefined => {
    const [author = "", ...rest] = uri.slice("inp://".length).split("/");
    if (!AUTHOR_ID.test(author)) {
        return undefined;
    }
    const [first = "", second = ""] = rest;
    if (rest.length === 0) {
        return { kind: "author", author };
    }
    if (rest.length === 1) {
        return HEX32.test(first) ? { kind: "envelope", author, id: first } : undefined;
    }
    return rest.length === 2 && parseRecordKey(`${first}/${second}`) !== undefined ? { kind: "record", author, key: `${first}/${second}` } : undefined;
};

// A reference from its URI (and an ATProto record's CID), or undefined for one this protocol does not read.
export const parseReference = (uri: string, cid?: string): Reference | undefined =>
    uri.length <= URI_MAX && uri.startsWith("inp://") ? parseInp(uri) : parseExternal(uri, cid);

// The one spelling of a reference, which indexes key by.
export const formatReference = (ref: Reference): string => {
    switch (ref.kind) {
        case "author":
            return `inp://${ref.author}`;
        case "envelope":
            return `inp://${ref.author}/${ref.id}`;
        case "record":
            return `inp://${ref.author}/${ref.key}`;
        default:
            return formatExternal(ref);
    }
};

// How a record field holds a reference: `{ "@id": uri }`, with an ATProto record's `cid` beside it.
export const RefFieldSchema = z.looseObject({ "@id": z.string().max(URI_MAX), cid: z.string().max(128).optional() });
export type RefField = z.infer<typeof RefFieldSchema>;

// The reference a record field holds, or undefined when it holds none this protocol reads.
export const referenceOf = (field: RefField | undefined): Reference | undefined => (field === undefined ? undefined : parseReference(field["@id"], field.cid));

export const referenceField = (ref: Reference): { readonly "@id": string; readonly cid?: string } =>
    ref.kind === "at" && ref.cid !== undefined ? { "@id": ref.uri, cid: ref.cid } : { "@id": formatReference(ref) };
