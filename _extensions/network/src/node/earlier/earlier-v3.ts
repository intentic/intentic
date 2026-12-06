import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { V3PublishedEntry, V3Publishing } from "../../wire.js";
import { headlineOf } from "../build.js";

/* WHAT THIS SANDBOX PUBLISHED AS AN intentic-network/3 AUTHOR, before the node moved to intentic-network/4 (schema.ts
   NODE3_MIGRATION): its own envelopes, listed read-only under "Earlier" in the Published tab. That author's id (`ik…`)
   is not the v4 one, and nothing here carries its envelopes over: nothing writes these tables any more, no door serves
   them, and they are kept, not deleted. */

const ROWS = 50;
const RowSchema = z.object({ id: z.string(), n: z.number(), key: z.string(), type: z.string(), op: z.enum([`put`, `del`]), at: z.string(), envelope: z.string().nullable() });
const EnvelopeSchema = z.looseObject({ head: z.looseObject({}), record: z.looseObject({ "@context": z.literal(`https://schema.org`), "@type": z.string() }).optional() });
const Count = z.object({ count: z.number() });

export const earlierV3 = (db: DatabaseSync): V3Publishing => {
    const self = db.prepare(`SELECT author FROM node3_self WHERE id = 1`).get();
    const author = self === undefined ? undefined : z.object({ author: z.string() }).parse(self).author;
    if (author === undefined) {
        return { size: 0, published: [] };
    }
    const size = Count.parse(db.prepare(`SELECT COUNT(*) AS count FROM node3_envelopes WHERE author = ? AND type <> 'DataCatalog'`).get(author)).count;
    const latest = new Set(
        db
            .prepare(`SELECT (SELECT l.id FROM node3_envelopes l WHERE l.author = e.author AND l.key = e.key AND l.envelope IS NOT NULL ORDER BY l.at DESC, l.id DESC LIMIT 1) AS id FROM node3_envelopes e WHERE e.author = ? GROUP BY e.key`)
            .all(author)
            .flatMap((row) => z.object({ id: z.string().nullable() }).parse(row).id ?? []),
    );
    const published = db
        .prepare(`SELECT id, n, key, type, op, at, envelope FROM node3_envelopes WHERE author = ? AND type <> 'DataCatalog' ORDER BY receivedAt DESC, at DESC, id DESC LIMIT ?`)
        .all(author, ROWS)
        .map((raw): V3PublishedEntry => {
            const row = RowSchema.parse(raw);
            const envelope = row.envelope === null ? undefined : EnvelopeSchema.safeParse(JSON.parse(row.envelope)).data;
            return {
                id: row.id,
                n: row.n,
                key: row.key,
                type: row.type,
                op: row.op,
                headline: row.op === `put` ? (headlineOf(envelope?.record) ?? null) : null,
                at: row.at,
                erased: row.envelope === null,
                current: row.op === `put` && row.envelope !== null && latest.has(row.id),
                cosigned: envelope?.head[`cosign`] !== undefined,
            };
        });
    return { size, author, published };
};
