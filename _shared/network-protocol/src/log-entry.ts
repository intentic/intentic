import { z } from "zod";
import { canonicalBytes } from "./bytes.js";
import { type Hash, leafHash } from "./merkle.js";
import { RecordKeySchema } from "./record-key.js";
import { RecordSchema } from "./records.js";
import { SealedSchema } from "./sealed.js";

/* ONE ENTRY OF AN AUTHOR'S LOG. An operation on one record key, in the order the author made it:
   - `put` sets the record at its key, superseding an earlier one there (whose entry stays in the log, so an edit is
     visible as an edit): readable by all (`record`), or sealed to its recipients (`sealed`, sealed.ts);
   - `del` removes the record at its key: an unlike, a retracted comment.
   Either may name earlier positions in `erases`: the host then serves those positions as their leaf hash alone, so the
   tree still verifies while the words are gone. A reader accepts an erased position only when a later entry names it.

   No entry carries a signature of its own. The leaf is SHA-256 over 0x00 and the entry's canonical JSON, and the
   author's signed checkpoint commits to every leaf, so an entry is proven by an inclusion proof against a checkpoint:
   about 32 bytes per doubling of the log, where a hybrid signature (hsig/1: Ed25519 and ML-DSA-87) is 4.7 KB, which a
   like cannot afford. One checkpoint signature covers every entry before it.

   `cosign` is opaque here: the host's proof that a person approved this entry (s2s's passkey co-signature over what the
   author chose). A reader that knows its form checks it; one that does not still verifies the entry. */

const Seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const EntrySchema = z
    .looseObject({
        v: z.literal(2),
        seq: Seq.describe("Its place in the log, from 0; the same as its leaf index."),
        at: z.iso.datetime().describe("When the log took it, UTC: the host's word."),
        op: z.enum(["put", "del"]),
        key: RecordKeySchema,
        record: RecordSchema.optional().describe("The record a put sets, readable by all; never on a del."),
        sealed: SealedSchema.optional().describe("Instead of `record`: the record sealed to its recipients (sealed.ts)."),
        erases: z.array(Seq).min(1).max(64).optional().describe("Earlier positions whose payload the host erases, ascending."),
        cosign: z.json().optional().describe("The host's proof that a person approved this entry."),
    })
    .superRefine((entry, context) => {
        const carried = Number(entry.record !== undefined) + Number(entry.sealed !== undefined);
        if (entry.op === "put" ? carried !== 1 : carried !== 0) {
            context.addIssue({ code: "custom", message: entry.op === "put" ? "a put carries its record, or its sealed record" : "a del carries no record" });
        }
        const erases = entry.erases ?? [];
        if (erases.some((position, at) => position >= entry.seq || (at > 0 && position <= (erases[at - 1] ?? -1)))) {
            context.addIssue({ code: "custom", message: "erases names earlier positions, ascending, each once" });
        }
    });
export type Entry = z.infer<typeof EntrySchema>;

// The leaf the tree hashes: the entry's canonical JSON, every field it was served with included.
export const entryLeaf = (entry: Entry): Hash => leafHash(canonicalBytes(entry));
