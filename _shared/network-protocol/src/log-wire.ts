import { z } from "zod";
import { HEX32 } from "./bytes.js";
import { CheckpointSchema } from "./log-checkpoint.js";
import { EntrySchema, ServedEntrySchema } from "./log-entry.js";
import { AddressSchema } from "./log-refs.js";

/* THE STRICT LOG'S DOORS (intentic-network/2), kept with the strict log for the network extension's version 2 node
   until it moves to envelopes, and for the parked ledger's witnesses: a log's entries, its inclusion and consistency
   proofs, an entry with what proves it (a bundle), and the notify ping. Relative to wherever a host mounts them (the
   version 2 node mounted them at `/door/intentic.network/v2/`). The social tier's doors are node-wire.ts. */

export const LOG_DOORS = {
    checkpoint: "log/checkpoint",
    entries: "log/entries",
    inclusion: "log/proof/inclusion",
    consistency: "log/proof/consistency",
    stream: "log/stream",
    notify: "notify",
} as const;

export const ENTRIES_PAGE_MAX = 256;
const PROOF_MAX = 64;

const Base64Hash = z.string().regex(/^[A-Za-z0-9+/]{43}=$/u, "a SHA-256 hash in standard base64");
const Seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const QuerySeq = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// GET log/entries?start=&end= (end exclusive, at most ENTRIES_PAGE_MAX apart).
export const EntriesQuerySchema = z.object({ start: QuerySeq, end: QuerySeq }).refine(({ start, end }) => end > start && end - start <= ENTRIES_PAGE_MAX, {
    message: `end is after start, at most ${ENTRIES_PAGE_MAX} apart`,
});
export const EntriesPageSchema = z.object({ entries: z.array(ServedEntrySchema).max(ENTRIES_PAGE_MAX) });

// GET log/proof/inclusion?index=&size=, GET log/proof/consistency?from=&to=
export const InclusionQuerySchema = z.object({ index: QuerySeq, size: QuerySeq });
export const ConsistencyQuerySchema = z.object({ from: QuerySeq, to: QuerySeq });
export const ProofSchema = z.object({ proof: z.array(Base64Hash).max(PROOF_MAX) });

// An entry with the checkpoint and inclusion proof that prove it (log-verify.ts checkBundle).
export const BundleSchema = z.object({
    address: AddressSchema,
    checkpoint: CheckpointSchema,
    seq: Seq,
    entry: EntrySchema,
    proof: z.array(Base64Hash).max(PROOF_MAX),
});

// POST notify: "an entry of my log references a record of yours; come and read it". It carries no trust: the receiver
// fetches the entry with its proof from the sender's own log.
export const NotifySchema = z.object({ from: AddressSchema, seq: Seq, leaf: z.string().regex(HEX32) });
