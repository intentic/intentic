import { z } from "zod";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64, fromHex, HEX32, toBase64, toHex } from "./bytes.js";
import { parseRecordKey } from "./record-key.js";

/* HOW ONE RECORD POINTS AT ANOTHER. A reference is written in the record itself, inside the signed data, as schema.org
   writes a link to a thing it does not embed: `{ "@id": "<uri>" }`. Atlas kept its links (`linksTo`) beside the signed
   envelope, so a registry could add or drop them; here they are part of what the author's checkpoint commits to.

   The `inp:` URIs:
   - `inp://<address>`                       an author (its log, its identity): what a follow or a mention names;
   - `inp://<address>/<seq>/<leaf hex>`      one entry, exactly: the position and the leaf hash that entry has, so the
                                             reference cannot be pointed at another version (ATProto's uri + cid);
   - `inp://<address>/<Type>/<rkey>`         a record by key, whatever its latest version: weaker, for a profile.
   Other networks are referenced by their own URIs, so a comment or a like can be about a bridged post too:
   `at://<did>/<collection>/<rkey>` (with the record's CID beside it, `{ "@id", "cid" }`), `nostr:<event id hex>`, and
   any `https://` address. An indexer keys what points at a thing by the reference's URI as `formatRef` spells it.

   And bytes of any size, by what they are rather than where: `ni:///sha-256;<base64url>` (RFC 6920 named information),
   a blob any node may store and serve, which its reader checks by hashing. A record stays small (records.ts) and names
   its video, its scan of a signed statute or its dataset this way; a sealed blob's key travels inside a sealed record
   (sealed.ts), so a node that relays both can read neither. */

export type Ref =
    | { readonly kind: "author"; readonly address: string }
    | { readonly kind: "entry"; readonly address: string; readonly seq: number; readonly leaf: string }
    | { readonly kind: "record"; readonly address: string; readonly key: string }
    | { readonly kind: "at"; readonly uri: string; readonly cid?: string | undefined }
    | { readonly kind: "nostr"; readonly id: string }
    | { readonly kind: "web"; readonly url: string }
    | { readonly kind: "blob"; readonly sha256: string };

// An author's address: the host or own domain its identity document is served at, lowercase, with a port only for tests.
export const ADDRESS = /^(?=.{1,253}(?::|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/u;
export const AddressSchema = z.string().regex(ADDRESS, "an address is a lowercase host name");

const SEQ = /^(?:0|[1-9]\d{0,14})$/u;
const AT_URI = /^at:\/\/[A-Za-z0-9:._%-]{1,256}(?:\/[A-Za-z0-9.-]{1,128}(?:\/[A-Za-z0-9._~:-]{1,512})?)?$/u;
const CID = /^b[a-z2-7]{20,120}$/u;
const NOSTR = /^nostr:([0-9a-f]{64})$/u;
const BLOB = /^ni:\/\/\/sha-256;([A-Za-z0-9_-]{43})$/u;

const base64UrlToHex = (text: string): string | undefined => {
    const bytes = fromBase64(`${text.replaceAll("-", "+").replaceAll("_", "/")}=`);
    return bytes?.length === 32 ? toHex(bytes) : undefined;
};
const hexToBase64Url = (hex: string): string => toBase64(fromHex(hex) ?? new Uint8Array()).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");

// The name of a blob: SHA-256 of its bytes, as an ni: URI.
export const blobUri = (bytes: Uint8Array): string => formatRef({ kind: "blob", sha256: toHex(sha256(bytes)) });

const webUrl = (text: string): string | undefined => {
    if (!URL.canParse(text)) {
        return undefined;
    }
    const url = new URL(text);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : undefined;
};

const parseInp = (uri: string): Ref | undefined => {
    const [address = "", ...rest] = uri.slice("inp://".length).split("/");
    if (!ADDRESS.test(address)) {
        return undefined;
    }
    if (rest.length === 0) {
        return { kind: "author", address };
    }
    const [first = "", second = ""] = rest;
    if (rest.length === 2 && SEQ.test(first) && HEX32.test(second)) {
        return { kind: "entry", address, seq: Number(first), leaf: second };
    }
    const key = `${first}/${second}`;
    return rest.length === 2 && parseRecordKey(key) !== undefined ? { kind: "record", address, key } : undefined;
};

// A reference from its URI (and an ATProto record's CID), or undefined for one this protocol does not read.
export const parseRef = (uri: string, cid?: string): Ref | undefined => {
    if (uri.length > 2048) {
        return undefined;
    }
    if (uri.startsWith("inp://")) {
        return parseInp(uri);
    }
    if (uri.startsWith("at://")) {
        if (!AT_URI.test(uri) || (cid !== undefined && !CID.test(cid))) {
            return undefined;
        }
        return { kind: "at", uri, cid };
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

// The one spelling of a reference, which indexers key by.
export const formatRef = (ref: Ref): string => {
    switch (ref.kind) {
        case "author":
            return `inp://${ref.address}`;
        case "entry":
            return `inp://${ref.address}/${ref.seq}/${ref.leaf}`;
        case "record":
            return `inp://${ref.address}/${ref.key}`;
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

// How a record field holds a reference: `{ "@id": uri }`, with an ATProto record's `cid` beside it.
export const RefFieldSchema = z.looseObject({ "@id": z.string().max(2048), cid: z.string().max(128).optional() });

export type RefField = z.infer<typeof RefFieldSchema>;

// The reference a record field holds, or undefined when it holds none this protocol reads.
export const refOf = (field: RefField | undefined): Ref | undefined => (field === undefined ? undefined : parseRef(field["@id"], field.cid));

export const refField = (ref: Ref): { readonly "@id": string; readonly cid?: string } =>
    ref.kind === "at" && ref.cid !== undefined ? { "@id": ref.uri, cid: ref.cid } : { "@id": formatRef(ref) };
