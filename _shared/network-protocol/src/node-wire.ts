import { z } from "zod";
import { HEX32 } from "./bytes.js";
import { CheckpointSchema } from "./log-checkpoint.js";
import { EntrySchema, ServedEntrySchema } from "./log-entry.js";
import { REL } from "./record-edges.js";
import { AddressSchema } from "./refs.js";

/* WHAT A NODE SERVES, relative to wherever its host mounts it (a sandbox mounts it at `/door/intentic.network/v2/`).
   Two roles, either or both per node:
   - a LOG, the author's own: its checkpoint, its entries, proofs, a stream of new checkpoints, one record with its
     proof, the blobs its records name, and the notify door other authors ping when one of their records references
     this one's or is sealed to it;
   - an INDEX over the logs it follows, scoped by record type through their catalogs: what references a target, the
     counts, and full-text search. Every item an index hands out is a bundle that verifies on its own, so an index can
     leave things out but cannot invent them; a count is its claim, and the reader who doubts it pages the items.
   Every door is a GET but notify. Hosts set their own limits, never above these. */

export const DOORS = {
    checkpoint: "log/checkpoint",
    entries: "log/entries",
    inclusion: "log/proof/inclusion",
    consistency: "log/proof/consistency",
    stream: "log/stream",
    record: "record",
    blob: "blob",
    notify: "notify",
    refs: "index/refs",
    counts: "index/counts",
    search: "index/search",
} as const;

export const ENTRIES_PAGE_MAX = 256;
export const INDEX_PAGE_MAX = 100;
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

// GET record?key= : the record now at a key, as a bundle; 404 when no record is there.
export const RecordQuerySchema = z.object({ key: z.string().max(200) });

// GET blob?sha256=<hex>: the bytes whose SHA-256 that is, any node that holds them (its own, or ones it keeps for
// others); the reader hashes what it gets. A sealed blob is served as its ciphertext like any other.
export const BlobQuerySchema = z.object({ sha256: z.string().regex(HEX32) });

// GET log/stream: server-sent events, each `event: checkpoint` with a checkpoint as its data, sent when the log grows.
export const STREAM_EVENT = "checkpoint";

// POST notify: "an entry of my log references a record of yours; come and read it". It carries no trust: the receiver
// fetches the entry with its proof from the sender's own log and indexes it only if it verifies and does reference one
// of its records. Webmention's shape, which is why threads gather at the post's own author without a global crawl.
export const NotifySchema = z.object({ from: AddressSchema, seq: Seq, leaf: z.string().regex(HEX32) });

const Rel = z.string().regex(REL, "a relation is <Type>.<property>, e.g. Comment.parentItem");
const Cursor = z.string().max(256);
const Limit = z.coerce.number().int().min(1).max(INDEX_PAGE_MAX).default(50);

// GET index/refs?target=&rel=&cursor=&limit=
export const RefsQuerySchema = z.object({ target: z.string().min(1).max(2048), rel: Rel.optional(), cursor: Cursor.optional(), limit: Limit });
export const IndexPageSchema = z.object({ items: z.array(BundleSchema).max(INDEX_PAGE_MAX), cursor: Cursor.optional() });

// GET index/counts?target=
export const CountsQuerySchema = z.object({ target: z.string().min(1).max(2048) });
export const CountsSchema = z.object({ target: z.string(), counts: z.record(Rel, z.number().int().min(0)).describe("Per relation, how many current records point at the target.") });

// GET index/search?q=&type=&lang=&cursor=&limit=
export const SearchQuerySchema = z.object({
    q: z.string().min(1).max(256),
    type: z.string().max(64).optional(),
    lang: z.string().max(35).optional(),
    cursor: Cursor.optional(),
    limit: Limit,
});
