import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { CheckpointSchema } from "@intentic/network-protocol";
import { type SandboxIdentity, SandboxIdentitySchema, type SandboxIdentityV2, SandboxIdentityV2Schema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { PeerStateSchema, WitnessedSchema } from "../../peers/peer-store.js";
import { type CoverageKey, CoverageKeySchema, type HolderView, HolderViewSchema } from "../../wire.js";
import type { FollowedLog } from "../../peers/peer-view.js";

/* THE AUTHORS THIS SANDBOX FOLLOWS, ON DISK. An intentic-network/4 author is a source of kind `intentic4`; its row
   (follow4_authors, FOLLOW4_MIGRATION in server/store.ts) holds the author id, the locator it was found at with the s2s
   identity document served there when it was followed by one, why the last read fell short, the coverage per device key,
   the holders the last read heard from and every holder it weighed, how many of its records carry a passkey
   co-signature that verifies, and the time its last read started (what the next one counts changes from). Its envelopes
   are the node's (node4_envelopes), kept as any holder keeps them.

   The intentic-network/3 rows (follow3_authors) and the intentic-network/2 ones (follow_authors, follow_entries) are no
   longer written: such a source moves to v4 on its next read (migrate.ts), and one that cannot stays listed from what
   its row last said. Nothing is deleted. */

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

export const FOLLOW3_MIGRATION = `CREATE TABLE follow3_authors (
        sourceId TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE, author TEXT NOT NULL, host TEXT, document TEXT,
        name TEXT, problem TEXT, coverage TEXT NOT NULL DEFAULT '[]', holders TEXT NOT NULL DEFAULT '[]',
        cosigned INTEGER NOT NULL DEFAULT 0, records INTEGER NOT NULL DEFAULT 0, readFrom INTEGER NOT NULL DEFAULT 0, syncedAt INTEGER
    );
    CREATE INDEX follow3_authors_author ON follow3_authors(author);`;

export const FOLLOW4_MIGRATION = `CREATE TABLE follow4_authors (
        sourceId TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE, author TEXT NOT NULL, host TEXT, document TEXT,
        name TEXT, problem TEXT, coverage TEXT NOT NULL DEFAULT '[]', holders TEXT NOT NULL DEFAULT '[]', ranked TEXT NOT NULL DEFAULT '[]',
        cosigned INTEGER NOT NULL DEFAULT 0, records INTEGER NOT NULL DEFAULT 0, readFrom INTEGER NOT NULL DEFAULT 0, syncedAt INTEGER
    );
    CREATE INDEX follow4_authors_author ON follow4_authors(author);`;

type Row = Record<string, SQLOutputValue>;

export interface Followed {
    readonly sourceId: string;
    // What the source follows: the author id, or the host or domain it was found at.
    readonly address: string;
    readonly author: string;
    readonly host: string | null;
    readonly document: SandboxIdentityV2 | null;
    readonly name: string | null;
    readonly problem: string | null;
    readonly coverage: readonly CoverageKey[];
    readonly holders: readonly string[];
    // Every holder the last read weighed, best coverage first.
    readonly ranked: readonly HolderView[];
    readonly cosigned: number;
    // Its current records the feed draws, of which `cosigned` carry a passkey co-signature.
    readonly records: number;
    readonly readFrom: number;
    readonly syncedAt: number | null;
}

// What one read found, kept with its time.
export interface FollowSync {
    readonly coverage: readonly CoverageKey[];
    readonly holders: readonly string[];
    readonly ranked: readonly HolderView[];
    readonly problem: string | null;
    readonly name: string | null;
    readonly cosigned: number;
    readonly records: number;
    readonly readFrom: number;
}

const FollowedRowSchema = z.object({
    sourceId: z.string(),
    address: z.string(),
    author: z.string(),
    host: z.string().nullable(),
    document: z.string().nullable(),
    name: z.string().nullable(),
    problem: z.string().nullable(),
    coverage: z.string(),
    holders: z.string(),
    ranked: z.string(),
    cosigned: z.number(),
    records: z.number(),
    readFrom: z.number(),
    syncedAt: z.number().nullable(),
});

const followedOf = (raw: Row): Followed => {
    const row = FollowedRowSchema.parse(raw);
    return {
        ...row,
        document: row.document === null ? null : (SandboxIdentityV2Schema.safeParse(JSON.parse(row.document)).data ?? null),
        coverage: z.array(CoverageKeySchema).parse(JSON.parse(row.coverage)),
        holders: z.array(z.string()).parse(JSON.parse(row.holders)),
        ranked: z.array(HolderViewSchema).catch([]).parse(JSON.parse(row.ranked)),
    };
};

// The columns of a followed author's row, v4's and v3's alike (follow3_authors got `ranked` from ROLES_MIGRATION).
const FOLLOWED_COLUMNS = `f.sourceId, s.address, f.author, f.host, f.document, f.name, COALESCE(s.lastError, f.problem) AS problem, f.coverage, f.holders, f.ranked, f.cosigned, f.records, f.readFrom, f.syncedAt`;

// A v2 source not moved yet, as its row last said (its pinned identity, its checkpoint): what the Peers tab lists.
const V2RowSchema = z.object({
    sourceId: z.string(),
    address: z.string(),
    document: z.string(),
    state: PeerStateSchema,
    problem: z.string().nullable(),
    checkpoint: z.string().nullable(),
    size: z.number(),
    cosigned: z.number(),
    witnessed: z.string(),
    evidence: z.string().nullable(),
    syncedAt: z.number().nullable(),
    lastError: z.string().nullable(),
});

export class FollowStore {
    constructor(private readonly db: DatabaseSync) {}

    followed(sourceId: string): Followed | undefined {
        const row = this.db.prepare(`SELECT f.*, s.address FROM follow4_authors f JOIN sources s ON s.id = f.sourceId WHERE f.sourceId = ?`).get(sourceId);
        return row === undefined ? undefined : followedOf(row);
    }

    all(): Followed[] {
        return this.db.prepare(`SELECT f.*, s.address FROM follow4_authors f JOIN sources s ON s.id = f.sourceId WHERE s.kind = 'intentic4' ORDER BY s.address`).all().map(followedOf);
    }

    // The author a source follows, and where it was found when that was by a locator.
    pin(sourceId: string, author: string, located?: { readonly host: string; readonly document: SandboxIdentityV2 }): void {
        this.db
            .prepare(`INSERT INTO follow4_authors(sourceId, author, host, document) VALUES (?, ?, ?, ?)
                ON CONFLICT(sourceId) DO UPDATE SET author = excluded.author, host = COALESCE(excluded.host, host), document = COALESCE(excluded.document, document)`)
            .run(sourceId, author, located?.host ?? null, located === undefined ? null : JSON.stringify(located.document));
    }

    synced(sourceId: string, sync: FollowSync, at: number): void {
        this.db
            .prepare(`UPDATE follow4_authors SET coverage = ?, holders = ?, ranked = ?, problem = ?, name = COALESCE(?, name), cosigned = ?, records = ?, readFrom = ?, syncedAt = ? WHERE sourceId = ?`)
            .run(JSON.stringify(sync.coverage), JSON.stringify(sync.holders), JSON.stringify(sync.ranked), sync.problem, sync.name, sync.cosigned, sync.records, sync.readFrom, at, sourceId);
    }

    setProblem(sourceId: string, problem: string | null): void {
        this.db.prepare(`UPDATE follow4_authors SET problem = ? WHERE sourceId = ?`).run(problem, sourceId);
    }

    // The intentic-network/3 sources still waiting to move, as their rows last said; the source's last error says why.
    waitingV3(): Followed[] {
        return this.db.prepare(`SELECT ${FOLLOWED_COLUMNS} FROM follow3_authors f JOIN sources s ON s.id = f.sourceId WHERE s.kind = 'intentic3' ORDER BY s.address`).all().map(followedOf);
    }

    // Where a v3 source found its author, when it was by a locator: what it may move to v4 by.
    v3Host(sourceId: string): string | undefined {
        const row = this.db.prepare(`SELECT host FROM follow3_authors WHERE sourceId = ?`).get(sourceId);
        return z.object({ host: z.string().nullable() }).optional().parse(row)?.host ?? undefined;
    }

    // The pinned s2s identity of a source of any version, for a press of Verify.
    document(sourceId: string): SandboxIdentity | undefined {
        const v4 = this.followed(sourceId)?.document;
        if (v4 !== undefined && v4 !== null) {
            return v4;
        }
        const v3 = this.db.prepare(`SELECT document FROM follow3_authors WHERE sourceId = ? AND document IS NOT NULL`).get(sourceId);
        if (v3 !== undefined) {
            return SandboxIdentitySchema.safeParse(JSON.parse(z.object({ document: z.string() }).parse(v3).document)).data;
        }
        const row = this.db.prepare(`SELECT document FROM follow_authors WHERE sourceId = ?`).get(sourceId);
        return row === undefined ? undefined : SandboxIdentitySchema.safeParse(JSON.parse(z.object({ document: z.string() }).parse(row).document)).data;
    }

    // The v2 sources still waiting to move, as their rows last said; the source's last error says why one did not.
    waitingV2(): FollowedLog[] {
        return this.db
            .prepare(`SELECT a.sourceId, a.address, a.document, a.state, a.problem, a.checkpoint, a.size, a.cosigned, a.witnessed, a.evidence, a.syncedAt, s.lastError
                FROM follow_authors a JOIN sources s ON s.id = a.sourceId WHERE s.kind = 'intentic2' ORDER BY a.address`)
            .all()
            .flatMap((raw): FollowedLog[] => {
                const row = V2RowSchema.parse(raw);
                const document = SandboxIdentitySchema.safeParse(JSON.parse(row.document));
                const checkpoint = row.checkpoint === null ? null : (CheckpointSchema.safeParse(JSON.parse(row.checkpoint)).data ?? null);
                if (!document.success) {
                    return [];
                }
                return [
                    {
                        sourceId: row.sourceId,
                        address: row.address,
                        document: document.data,
                        state: row.state,
                        problem: row.lastError ?? row.problem,
                        size: row.size,
                        cosigned: row.cosigned,
                        witnessed: z.array(WitnessedSchema).catch([]).parse(JSON.parse(row.witnessed)),
                        syncedAt: row.syncedAt,
                        checkpoint,
                        evidence: row.evidence === null ? null : {},
                    },
                ];
            });
    }
}
