import { z } from "zod";
import { HEX32 } from "./bytes.js";
import { parseRecordKey } from "./record-key.js";
import { type ExternalRef, formatExternal, formatReference, parseExternal, parseReference, URI_MAX } from "./refs.js";

/* THE STRICT LOG'S REFERENCES (intentic-network/2), kept for the parked ledger (`@intentic/network-ledger`), whose log
   accounts are `inp://<address>`, and for the network extension's version 2 node until it moves to envelopes. They name
   an author by the host its identity document is served at, which envelopes stopped doing in intentic-network/3:
   - `inp://<address>`                    an author's log;
   - `inp://<address>/<seq>/<leaf hex>`   one entry of it, by position and leaf hash;
   - `inp://<address>/<Type>/<rkey>`      a record in it by key.
   The other networks' forms and blobs are the same in both versions (refs.ts).

   `readRef` reads a reference of either version, which is what a record's profile checks: a record in a strict-log entry
   keeps verifying as it did, and an envelope refuses the strict forms on top (envelope.ts). */

export type Ref =
    | { readonly kind: "author"; readonly address: string }
    | { readonly kind: "entry"; readonly address: string; readonly seq: number; readonly leaf: string }
    | { readonly kind: "record"; readonly address: string; readonly key: string }
    | ExternalRef;

// A host or own domain, lowercase, with a port only for tests.
export const ADDRESS = /^(?=.{1,253}(?::|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/u;
export const AddressSchema = z.string().regex(ADDRESS, "an address is a lowercase host name");

const SEQ = /^(?:0|[1-9]\d{0,14})$/u;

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

// A strict-log reference from its URI (and an ATProto record's CID), or undefined.
export const parseRef = (uri: string, cid?: string): Ref | undefined => (uri.length <= URI_MAX && uri.startsWith("inp://") ? parseInp(uri) : parseExternal(uri, cid));

export const formatRef = (ref: Ref): string => {
    switch (ref.kind) {
        case "author":
            return `inp://${ref.address}`;
        case "entry":
            return `inp://${ref.address}/${ref.seq}/${ref.leaf}`;
        case "record":
            return `inp://${ref.address}/${ref.key}`;
        default:
            return formatExternal(ref);
    }
};

export const refOf = (field: { readonly "@id": string; readonly cid?: string | undefined } | undefined): Ref | undefined =>
    field === undefined ? undefined : parseRef(field["@id"], field.cid);

export const refField = (ref: Ref): { readonly "@id": string; readonly cid?: string } =>
    ref.kind === "at" && ref.cid !== undefined ? { "@id": ref.uri, cid: ref.cid } : { "@id": formatRef(ref) };

// What a reference names, whichever version spelled it.
export type RefCategory = "author" | "content" | "blob";
export interface ReadRef {
    // Its one spelling, which an index keys by and a target key is derived from.
    readonly uri: string;
    readonly category: RefCategory;
    // Spelled in the strict log's forms, naming a host: refused inside an envelope.
    readonly strictLog: boolean;
}

const categoryOf = (kind: string): RefCategory => (kind === "author" ? "author" : kind === "blob" ? "blob" : "content");

// A reference of either version: an envelope's forms first (refs.ts), the strict log's otherwise.
export const readRef = (uri: string, cid?: string): ReadRef | undefined => {
    const current = parseReference(uri, cid);
    if (current !== undefined) {
        return { uri: formatReference(current), category: categoryOf(current.kind), strictLog: false };
    }
    const strict = parseRef(uri, cid);
    return strict === undefined ? undefined : { uri: formatRef(strict), category: categoryOf(strict.kind), strictLog: true };
};
