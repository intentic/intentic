import { z } from "zod";
import { OkSchema } from "./shared.js";

// WHOLE-RECORD WRITES, CHECKED AGAINST THE COPY THEY WERE MADE FROM. A role, an access, a person's row on the roster and an
// automation are each written whole, with no field-level patch: each is a file a person may also edit by hand, and a
// round trip through a screen should leave a change a reviewer recognises. A screen that wrote one back from a copy it
// read earlier took back, unseen, whatever a second window, an agent or another manager had changed in it meanwhile. So
// a read names the revision each record is stored at, a write may name the revision it was made from, and a write made
// from a record that has moved since is refused (409) with the record as it now stands, for the writer to move its
// change onto and send again. A write naming no revision is taken as it always was, so a client that never read one (an
// older editor, the phone, a script) keeps working, and a sandbox that keeps none simply never names one.

/** A stored record's revision: it moves whenever anything stored in it does, a hand edit to its file included. Opaque. */
export const RevisionSchema = z
    .string()
    .min(1)
    .max(64)
    .describe("The revision the record is stored at. It moves whenever anything stored in it does, a hand edit included. Compare it; never read meaning into it.");
export type Revision = z.infer<typeof RevisionSchema>;

/** What a checked whole-record write answers: done, and the revision it left the record at. */
export const SavedSchema = OkSchema.extend({
    revision: RevisionSchema.optional().describe(
        "The revision the record is stored at after this write: the one the next write from the same copy names. Absent from a sandbox that keeps none.",
    ),
});
export type Saved = z.infer<typeof SavedSchema>;

/** The `reason` a stale write's refusal names, beside the record as it now stands (the `*ConflictSchema` of each record). */
export const STALE_WRITE = "stale";

/**
 * A stale write's refusal as the error a client throws for it: an oRPC error, or one shaped like it (the HTTP `status`
 * and the refusal's `data`), its `data` the record's `*ConflictSchema`. A caught error parses with it only when it is
 * one; every other failure, a 409 of another kind included, does not.
 */
export const staleRefusal = <Conflict extends z.ZodType>(conflict: Conflict) => z.object({ status: z.literal(409), data: conflict });
