import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { toHex, utf8 } from "./bytes.js";

/* WHERE A RECORD LIVES IN ITS AUTHOR'S LOG: `<Type>/<rkey>`, ATProto's collection/rkey with the collection being the
   record's schema.org type. A later `put` to the same key supersedes the record (a profile edit, a corrected post), a
   `del` removes it, and the log keeps the order of both. Three kinds of rkey:
   - `self` for what an author has one of: its profile (`Person/self`) and its catalog (`DataCatalog/self`);
   - a target key for what an author does once per thing (a like, a share, a bookmark, agreeing or not, a vote, an
     endorsement, a follow): derived from the target's reference, so a second like of the same post is the same key, a
     changed vote is a put over the first, and every indexer can rely on one of each per author per target without
     counting the author's history;
   - a time id for everything else (posts, comments, articles): sortable, unique per author. */

export const TYPE_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/u;
const RKEY = /^[A-Za-z0-9._~:-]{1,128}$/u;

export const SELF = "self";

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
    if (slash < 0 || !TYPE_NAME.test(type) || !RKEY.test(rkey) || rkey === "." || rkey === "..") {
        return undefined;
    }
    return { type, rkey };
};

export const recordKey = (type: string, rkey: string): string => `${type}/${rkey}`;

// The rkey of an action taken once per target: the first 128 bits of SHA-256 over the target's reference URI, hex.
export const targetRkey = (targetUri: string): string => toHex(sha256(utf8(targetUri))).slice(0, 32);

// The types whose rkey is a target key, and the record field naming that target.
export const TARGET_KEYED = {
    LikeAction: "object",
    DislikeAction: "object",
    ShareAction: "object",
    BookmarkAction: "object",
    AgreeAction: "object",
    DisagreeAction: "object",
    VoteAction: "object",
    EndorseAction: "object",
    FollowAction: "object",
} as const satisfies Readonly<Record<string, string>>;
export const isTargetKeyed = (type: string): type is keyof typeof TARGET_KEYED => Object.hasOwn(TARGET_KEYED, type);
// The types an author has one of.
export const SINGLETONS: ReadonlySet<string> = new Set(["Person", "DataCatalog"]);

const SORTABLE = "234567abcdefghijklmnopqrstuvwxyz";

// A time id (ATProto's TID): 53 bits of microseconds since the epoch and 10 bits of clock id, as 13 base32-sortable
// characters, so ids sort by when they were made. `clock` breaks ties between ids made in one microsecond.
export const timeRkey = (nowMs: number, clock: number): string => {
    let value = (BigInt(Math.floor(nowMs * 1000)) << 10n) | BigInt(clock & 0x3ff);
    let text = "";
    for (let at = 0; at < 13; at++) {
        text = (SORTABLE[Number(value & 31n)] ?? "2") + text;
        value >>= 5n;
    }
    return text;
};
