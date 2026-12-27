import { createHash } from "node:crypto";
import type { JsonValue } from "@intentic/base/json";
import { STALE_WRITE } from "@intentic/sandbox-contract/schemas/revisions";
import type { z } from "zod";
import { canonical } from "./evolution/absent-keys.js";

// THE REVISION A WHOLE-RECORD WRITE IS CHECKED AGAINST (sandbox-contract schemas/revisions.ts). A role, a bot, a
// person's row and an automation are taken whole, and a screen writing one back from a copy it read earlier would take
// back whatever moved in it since. So each read names the revision a record is stored at, and a write naming one is made
// only while the record still stands there, checked inside the store's own update so nothing lands between the check
// and the write.
// The revision is the record's content, hashed: nothing is stored for it, and a hand edit to the file moves it exactly as
// a route's write does. Taken over the record as the store's schema reads it, keys sorted and absent fields absent, so
// two spellings of one record are one revision and a key this build does not know moves none.

/** The revision `record` is stored at, the record as the store's schema reads it. */
export const revisionOf = <Stored>(record: Stored): string => {
    // Through JSON once, so a member holding undefined reads as the absent field it is on disk.
    // SAFETY: a parsed record of plain values, so its JSON round trip is a JsonValue by construction.
    const plain = JSON.parse(JSON.stringify(record)) as JsonValue;
    return createHash("sha256").update(JSON.stringify(canonical(plain))).digest("base64url").slice(0, 22);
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

/**
 * What a route does with a write that failed (`.catch(staleAs(errors.CONFLICT, RoleSchema))`): one refused as stale becomes
 * the route's CONFLICT, handing back the record as the wire's `schema` reads it now, at its revision, or none once it was
 * removed. Any other failure passes as it came.
 */
export const staleAs =
    <T extends object>(
        conflict: (refusal: { readonly data: { reason: typeof STALE_WRITE; current?: T & { revision: string } } }) => Error,
        schema: z.ZodType<T>,
    ) =>
    (error: unknown): never => {
        if (!(error instanceof StaleRevision)) {
            throw error;
        }
        const { current } = error as StaleRevision<unknown>;
        throw conflict({ data: { reason: STALE_WRITE, ...(current === undefined ? {} : { current: { ...schema.parse(current), revision: revisionOf(current) } }) } });
    };
