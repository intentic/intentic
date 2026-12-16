import { createHash } from "node:crypto";
import type { JsonValue } from "@intentic/base/json";
import type { z } from "zod";

// THE REVISION A WHOLE-RECORD WRITE IS CHECKED AGAINST (sandbox-contract schemas/revisions.ts). A role, an area, a
// person's row and an automation are taken whole, and a screen writing one back from a copy it read earlier would take
// back whatever moved in it since. So each read names the revision a record is stored at, and a write naming one is made
// only while the record still stands there, checked inside the store's own update so nothing lands between the check
// and the write.
// The revision is the record's content, hashed: nothing is stored for it, and a hand edit to the file moves it exactly as
// a route's write does. Taken over the record as the store's schema reads it, keys sorted and absent fields absent, so
// two spellings of one record are one revision and a key this build does not know moves none.

type JsonObject = { readonly [key: string]: JsonValue };
const isJsonObject = (value: JsonValue): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

// A JSON value with every object's keys sorted, so two spellings of one record hash alike.
const sorted = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) {
        return value.map(sorted);
    }
    if (!isJsonObject(value)) {
        return value;
    }
    return Object.fromEntries(
        Object.keys(value)
            .toSorted()
            .map((key) => [key, sorted(value[key] ?? null)]),
    );
};

/** The revision `record` is stored at, the record as the store's schema reads it. */
export const revisionOf = <Stored>(record: Stored): string => {
    // Through JSON once, so a member holding undefined reads as the absent field it is on disk.
    // SAFETY: a parsed record of plain values, so its JSON round trip is a JsonValue by construction.
    const plain = JSON.parse(JSON.stringify(record)) as JsonValue;
    return createHash("sha256").update(JSON.stringify(sorted(plain))).digest("base64url").slice(0, 22);
};

/** A write made from `base` refused because the record has moved since: `current` is how it stands now, absent when removed. */
export class StaleRevision<T> extends Error {
    constructor(readonly current: T | undefined) {
        super(current === undefined ? "it has been removed since it was read" : "it has changed since it was read");
        this.name = "StaleRevision";
    }
}

/** Refuses (StaleRevision) a write made from revision `base` of a record that now stands as `current`; nothing when no revision was named. */
export const holdsAt = <T>(current: T | undefined, base: string | undefined): void => {
    if (base !== undefined && (current === undefined || revisionOf(current) !== base)) {
        throw new StaleRevision(current);
    }
};

/** The record with the revision it is stored at, as a read and a stale write's refusal hand it out. */
export const revised = <T extends object>(record: T): T & { readonly revision: string } => ({ ...record, revision: revisionOf(record) });

/** The record a stale write's refusal hands back: how it stands now, read by the wire's `schema`, at its revision; undefined once removed. */
export const staleCurrent = <T extends object>(error: StaleRevision<unknown>, schema: z.ZodType<T>): (T & { readonly revision: string }) | undefined =>
    error.current === undefined ? undefined : { ...schema.parse(error.current), revision: revisionOf(error.current) };
