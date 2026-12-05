import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { type Checkpoint, CheckpointSchema, type CheckedEntry, canonicalJson, type Entry, EntrySchema, fromHex, type Hash, toHex } from "@intentic/network-protocol";
import { type SandboxIdentity, SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { PeerStateSchema, type PeerState, type Witnessed, WitnessedSchema } from "../../peers/peer-store.js";

/* THE intentic-network/2 AUTHORS THIS SANDBOX FOLLOWS, ON DISK (migration 7 of server/store.ts). Each is a source of kind
   `intentic2`, and its row holds what peers/peer-store.ts holds for a v1 peer: the identity pinned on first contact, the
   last checkpoint verified and its size, how many entries carried a passkey co-signature that verified, which witnesses
   cosigned that checkpoint, and, when it was caught signing two histories, the two checkpoints that prove it. Every leaf
   is kept, with its key and the entry's canonical JSON (NULL once a later entry erased it), so the next range is checked
   against the whole history already verified, an erasure finds the record it takes away, and a later mirror door can
   serve exactly what was verified. */

export const FOLLOW_MIGRATION = `CREATE TABLE follow_authors (
        sourceId TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE, address TEXT NOT NULL, host TEXT NOT NULL,
        document TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('ok', 'held', 'equivocation')), problem TEXT,
        checkpoint TEXT, size INTEGER NOT NULL DEFAULT 0, cosigned INTEGER NOT NULL DEFAULT 0, witnessed TEXT NOT NULL DEFAULT '[]',
        evidence TEXT, syncedAt INTEGER
    );
    CREATE TABLE follow_entries (
        sourceId TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE, seq INTEGER NOT NULL, leaf TEXT NOT NULL,
        key TEXT, entry TEXT, PRIMARY KEY (sourceId, seq)
    );
    CREATE INDEX follow_entries_key ON follow_entries(sourceId, key, seq);`;

type Row = Record<string, SQLOutputValue>;

// What proves an equivocation: the checkpoint verified before, and the signed one that cannot follow it.
export const FollowEvidenceSchema = z.object({ earlier: CheckpointSchema, later: CheckpointSchema, why: z.string() });
export type FollowEvidence = z.infer<typeof FollowEvidenceSchema>;

export interface Followed {
    readonly sourceId: string;
    readonly address: string;
    readonly host: string;
    readonly document: SandboxIdentity;
    readonly state: PeerState;
    readonly problem: string | null;
    readonly checkpoint: Checkpoint | null;
    readonly size: number;
    readonly cosigned: number;
    readonly witnessed: readonly Witnessed[];
    readonly evidence: FollowEvidence | null;
    readonly syncedAt: number | null;
}

const FollowedRowSchema = z.object({
    sourceId: z.string(),
    address: z.string(),
    host: z.string(),
    document: z.string(),
    state: PeerStateSchema,
    problem: z.string().nullable(),
    checkpoint: z.string().nullable(),
    size: z.number(),
    cosigned: z.number(),
    witnessed: z.string(),
    evidence: z.string().nullable(),
    syncedAt: z.number().nullable(),
});

const followedOf = (raw: Row): Followed => {
    const row = FollowedRowSchema.parse(raw);
    return {
        ...row,
        document: SandboxIdentitySchema.parse(JSON.parse(row.document)),
        checkpoint: row.checkpoint === null ? null : CheckpointSchema.parse(JSON.parse(row.checkpoint)),
        witnessed: z.array(WitnessedSchema).parse(JSON.parse(row.witnessed)),
        evidence: row.evidence === null ? null : FollowEvidenceSchema.parse(JSON.parse(row.evidence)),
    };
};

// One range verified against a checkpoint (log-verify.ts checkRange): its entries, the positions it erased, and how many
// of its entries carried a passkey co-signature that verified.
export interface FollowAppend {
    readonly checkpoint: Checkpoint;
    readonly size: number;
    readonly entries: readonly CheckedEntry[];
    readonly erased: readonly number[];
    readonly cosigned: number;
}

const entryOf = (text: string | null): Entry | undefined => (text === null ? undefined : EntrySchema.parse(JSON.parse(text)));

export class FollowStore {
    constructor(private readonly db: DatabaseSync) {}

    followed(sourceId: string): Followed | undefined {
        const row = this.db.prepare(`SELECT * FROM follow_authors WHERE sourceId = ?`).get(sourceId);
        return row === undefined ? undefined : followedOf(row);
    }

    all(): Followed[] {
        return this.db.prepare(`SELECT * FROM follow_authors ORDER BY address`).all().map(followedOf);
    }

    pin(sourceId: string, address: string, host: string, document: SandboxIdentity): void {
        this.db
            .prepare(`INSERT INTO follow_authors(sourceId, address, host, document, state) VALUES (?, ?, ?, ?, 'ok') ON CONFLICT(sourceId) DO UPDATE SET address = excluded.address, host = excluded.host, document = excluded.document`)
            .run(sourceId, address, host, JSON.stringify(document));
    }

    hold(sourceId: string, state: Exclude<PeerState, `ok`>, problem: string, evidence?: FollowEvidence): void {
        this.db.prepare(`UPDATE follow_authors SET state = ?, problem = ?, evidence = COALESCE(?, evidence) WHERE sourceId = ?`).run(state, problem, evidence === undefined ? null : JSON.stringify(evidence), sourceId);
    }

    // A person looked and lets it run again: the evidence stays on record until the source is removed.
    release(sourceId: string): void {
        this.db.prepare(`UPDATE follow_authors SET state = 'ok', problem = NULL WHERE sourceId = ?`).run(sourceId);
    }

    leaves(sourceId: string, size: number): Hash[] {
        return this.db
            .prepare(`SELECT leaf FROM follow_entries WHERE sourceId = ? AND seq < ? ORDER BY seq`)
            .all(sourceId, size)
            .map((row) => fromHex(z.object({ leaf: z.string() }).parse(row).leaf) ?? new Uint8Array(32));
    }

    // The key an earlier position wrote, when it was served whole at least once.
    keyAt(sourceId: string, seq: number): string | undefined {
        const row = this.db.prepare(`SELECT key FROM follow_entries WHERE sourceId = ? AND seq = ?`).get(sourceId, seq);
        return row === undefined ? undefined : (z.object({ key: z.string().nullable() }).parse(row).key ?? undefined);
    }

    // The latest position at a key, and its entry while it is not erased.
    latest(sourceId: string, key: string): { readonly seq: number; readonly entry?: Entry | undefined } | undefined {
        const row = this.db.prepare(`SELECT seq, entry FROM follow_entries WHERE sourceId = ? AND key = ? ORDER BY seq DESC LIMIT 1`).get(sourceId, key);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ seq: z.number(), entry: z.string().nullable() }).parse(row);
        return { seq: parsed.seq, entry: entryOf(parsed.entry) };
    }

    appendVerified(sourceId: string, append: FollowAppend, at: number): void {
        for (const checked of append.entries) {
            this.db
                .prepare(`INSERT OR REPLACE INTO follow_entries(sourceId, seq, leaf, key, entry) VALUES (?, ?, ?, ?, ?)`)
                .run(sourceId, checked.seq, toHex(checked.leaf), checked.entry?.key ?? null, checked.entry === undefined ? null : canonicalJson(checked.entry));
        }
        for (const seq of append.erased) {
            this.db.prepare(`UPDATE follow_entries SET entry = NULL WHERE sourceId = ? AND seq = ?`).run(sourceId, seq);
        }
        this.db
            .prepare(`UPDATE follow_authors SET checkpoint = ?, size = ?, cosigned = cosigned + ?, syncedAt = ?, problem = NULL WHERE sourceId = ?`)
            .run(JSON.stringify(append.checkpoint), append.size, append.cosigned, at, sourceId);
    }

    synced(sourceId: string, at: number): void {
        this.db.prepare(`UPDATE follow_authors SET syncedAt = ? WHERE sourceId = ?`).run(at, sourceId);
    }

    witnessed(sourceId: string, witnessed: readonly Witnessed[]): void {
        this.db.prepare(`UPDATE follow_authors SET witnessed = ? WHERE sourceId = ?`).run(JSON.stringify(witnessed), sourceId);
    }
}
