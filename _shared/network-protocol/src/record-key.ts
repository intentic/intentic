import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { toHex, utf8 } from "./bytes.js";

/* WHERE A RECORD LIVES AMONG ITS AUTHOR'S RECORDS: `<Type>/<rkey>`, ATProto's collection/rkey with the collection being
   the record's schema.org type. No envelope carries a key. It is derived from the record's own data (`keyOf` in
   records.ts, by the rule the type's profile states), so a writer, a holder's index and a reader all compute the same
   one, and nobody can file a record under a key its data does not give. A later envelope whose record derives the same
   key is a newer version of that record. Three kinds of rkey:
   - `self` for what an author has one of: its profile (`Person/self`) and its catalog (`DataCatalog/self`);
   - a target key for what an author does once per thing (a like, a share, a bookmark, agreeing or not, a vote, an
     endorsement, a follow): derived from the target's reference, so a second like of the same post is the same key, a
     changed vote is a newer version of the first, and every indexer can rely on one of each per author per target
     without counting the author's history;
   - the record's own schema.org `identifier` for everything else: a writer sets a time id on a post, a comment or an
     article, and signs the same identifier again to edit it.
   A record that derives no key is a one-off: it has no versions, and only its envelope's id names it. */

export const TYPE_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/u;
const RKEY = /^[A-Za-z0-9._~:-]{1,128}$/u;

export const SELF = "self";

export const isRkey = (rkey: string): boolean => RKEY.test(rkey) && rkey !== "." && rkey !== "..";
// What a record's `identifier` must be for the record to have a key.
export const RkeySchema = z.string().refine(isRkey, { message: "an rkey is 1 to 128 of A-Z a-z 0-9 . _ ~ : -" });

export const RecordKeySchema = z
    .string()
    .max(200)
    .refine((key) => parseRecordKey(key) !== undefined, { message: "a record key is <SchemaType>/<rkey>" });

export interface RecordKey {
    readonly type: string;
    readonly rkey: string;
}

export const parseRecordKey = (key: string): RecordKey | undefined => {
    const slash = key.indexOf("/");
    const type = key.slice(0, slash);
    const rkey = key.slice(slash + 1);
    if (slash < 0 || !TYPE_NAME.test(type) || !isRkey(rkey)) {
        return undefined;
    }
    return { type, rkey };
};

export const recordKey = (type: string, rkey: string): string => `${type}/${rkey}`;

// The rkey of an action taken once per target: the first 128 bits of SHA-256 over the target's reference URI, hex.
export const targetRkey = (targetUri: string): string => toHex(sha256(utf8(targetUri))).slice(0, 32);

const SORTABLE = "234567abcdefghijklmnopqrstuvwxyz";

// A time id (ATProto's TID): 53 bits of microseconds since the epoch and 10 bits of clock id, as 13 base32-sortable
// characters, so ids sort by when they were made. `clock` breaks ties between ids made in one microsecond. It is what a
// writer sets as the `identifier` of a new post, comment or article.
export const timeRkey = (nowMs: number, clock: number): string => {
    let value = (BigInt(Math.floor(nowMs * 1000)) << 10n) | BigInt(clock & 0x3ff);
    let text = "";
    for (let at = 0; at < 13; at++) {
        text = (SORTABLE[Number(value & 31n)] ?? "2") + text;
        value >>= 5n;
    }
    return text;
};
