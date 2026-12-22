import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { V2PublishedEntry, V2Publishing } from "../../wire.js";
import { headlineOf } from "../build.js";

/* WHAT THIS SANDBOX PUBLISHED TO ITS intentic-network/2 LOG, before the node moved to intentic-network/3 (schema.ts
   NODE_MIGRATION): listed read-only under "Earlier" in the Published tab. Nothing writes these tables any more and no
   door serves them; they are kept, not deleted. */

const ROWS = 50;
const RowSchema = z.object({ seq: z.number(), key: z.string(), type: z.string(), op: z.enum([`put`, `del`]), at: z.string(), entry: z.string().nullable() });
const EntrySchema = z.looseObject({ record: z.looseObject({ "@context": z.literal(`https://schema.org`), "@type": z.string() }).optional(), cosign: z.json().optional() });

export const earlierV2 = (db: DatabaseSync): V2Publishing => {
    const size = z.object({ count: z.number() }).parse(db.prepare(`SELECT COUNT(*) AS count FROM node_entries WHERE type <> 'DataCatalog'`).get()).count;
    const rows = db
        .prepare(`SELECT seq, key, type, op, at, entry FROM node_entries WHERE type <> 'DataCatalog' ORDER BY seq DESC LIMIT ?`)
        .all(ROWS)
        .map((raw) => RowSchema.parse(raw));
    const latest = new Map<string, number>();
    for (const row of db.prepare(`SELECT key, MAX(seq) AS seq FROM node_entries GROUP BY key`).all()) {
        const parsed = z.object({ key: z.string(), seq: z.number() }).parse(row);
        latest.set(parsed.key, parsed.seq);
    }
    const published = rows.map((row): V2PublishedEntry => {
        const entry = row.entry === null ? undefined : EntrySchema.safeParse(JSON.parse(row.entry)).data;
        return {
            seq: row.seq,
            key: row.key,
            type: row.type,
            op: row.op,
            headline: row.op === `put` ? (headlineOf(entry?.record) ?? null) : null,
            at: row.at,
            erased: row.entry === null,
            current: row.op === `put` && row.entry !== null && latest.get(row.key) === row.seq,
            cosigned: entry?.cosign !== undefined,
        };
    });
    return { size, published };
};
