import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { type Edge, type EdgeRel, edgesOf, isDeleteAction, type NetworkRecord, REL } from "@intentic/network-protocol";
import { z } from "zod";
import { wordsOf } from "./record-words.js";

/* THE NODE'S REVERSE INDEX AND WORDS (node4_edges, node4_texts): what every record that stands points at, and the words
   it says, keyed by the reference it stands at, so a DeleteAction or a newer version replaces them in place. node-store.ts
   keeps them in step with the envelopes; the doors and the thread read them. */

// A row of the reverse index or of the words: whose record, at which reference, which envelope, and the cursor's parts.
export interface IndexRow {
    readonly id: number;
    readonly author: string;
    readonly ref: string;
    readonly envelope: string;
    readonly at: string;
}

// Where a page continues: strictly after this time and row.
export interface After {
    readonly at: string;
    readonly id: number;
}

const IndexRowSchema = z.object({ id: z.number(), author: z.string(), ref: z.string(), envelope: z.string(), at: z.string() });

export class NodeIndex {
    constructor(
        protected readonly db: DatabaseSync,
        readonly fullText: boolean,
    ) {
        if (fullText) {
            this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS node4_search USING fts5(text, content='node4_texts', content_rowid='id');
                CREATE TRIGGER IF NOT EXISTS node4_texts_insert AFTER INSERT ON node4_texts BEGIN
                    INSERT INTO node4_search(rowid, text) VALUES (new.id, new.text); END;
                CREATE TRIGGER IF NOT EXISTS node4_texts_delete AFTER DELETE ON node4_texts BEGIN
                    INSERT INTO node4_search(node4_search, rowid, text) VALUES ('delete', old.id, old.text); END;
                CREATE TRIGGER IF NOT EXISTS node4_texts_update AFTER UPDATE ON node4_texts BEGIN
                    INSERT INTO node4_search(node4_search, rowid, text) VALUES ('delete', old.id, old.text);
                    INSERT INTO node4_search(rowid, text) VALUES (new.id, new.text); END;`);
            // Covers a database first opened on an SQLite build without FTS5.
            this.db.exec(`INSERT INTO node4_search(node4_search) VALUES ('rebuild')`);
        }
    }

    // The index and the words at a reference, brought to the record that stands there now (or nothing).
    protected reindex(author: string, ref: string, live: { readonly id: string; readonly at: string; readonly record: NetworkRecord } | undefined): void {
        this.db.prepare(`DELETE FROM node4_edges WHERE ref = ?`).run(ref);
        this.db.prepare(`DELETE FROM node4_texts WHERE ref = ?`).run(ref);
        if (live === undefined || isDeleteAction(live.record)) {
            return;
        }
        for (const edge of edgesOf(live.record)) {
            this.db.prepare(`INSERT OR REPLACE INTO node4_edges(target, rel, author, ref, envelope, at) VALUES (?, ?, ?, ?, ?, ?)`).run(edge.target, edge.rel, author, ref, live.id, live.at);
        }
        const words = wordsOf(live.record);
        if (words !== undefined) {
            this.db.prepare(`INSERT INTO node4_texts(author, ref, envelope, type, lang, at, text) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(author, ref, live.id, words.type, words.lang ?? null, live.at, words.text);
        }
    }

    // The edges the record standing at a reference holds here (what a DeleteAction of it takes away).
    edgesAt(ref: string): Edge[] {
        return this.db
            .prepare(`SELECT target, rel FROM node4_edges WHERE ref = ?`)
            .all(ref)
            .map((row) => z.object({ target: z.string(), rel: z.string().regex(REL) }).parse(row));
    }

    refs(target: string, rel: EdgeRel | undefined, after: After | undefined, limit: number): IndexRow[] {
        const where = [`target = ?`];
        const args: SQLInputValue[] = [target];
        if (rel !== undefined) {
            where.push(`rel = ?`);
            args.push(rel);
        }
        if (after !== undefined) {
            where.push(`(at > ? OR (at = ? AND id > ?))`);
            args.push(after.at, after.at, after.id);
        }
        return this.db
            .prepare(`SELECT id, author, ref, envelope, at FROM node4_edges WHERE ${where.join(` AND `)} ORDER BY at, id LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }

    counts(target: string): Partial<Record<EdgeRel, number>> {
        const rows = this.db.prepare(`SELECT rel, COUNT(*) AS count FROM node4_edges WHERE target = ? GROUP BY rel`).all(target);
        return Object.fromEntries(
            rows.map((row) => {
                const parsed = z.object({ rel: z.string(), count: z.number() }).parse(row);
                return [parsed.rel, parsed.count];
            }),
        );
    }

    // Records that stand whose words hold every word of `query` (FTS5), or the phrase (escaped LIKE), newest first.
    search(query: string, filter: { readonly type?: string | undefined; readonly lang?: string | undefined; readonly author?: string | undefined }, after: After | undefined, limit: number): IndexRow[] {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (this.fullText) {
            where.push(`id IN (SELECT rowid FROM node4_search WHERE node4_search MATCH ?)`);
            args.push(
                query
                    .trim()
                    .split(/\s+/u)
                    .map((word) => `"${word.replaceAll(`"`, `""`)}"`)
                    .join(` AND `),
            );
        } else {
            where.push(`text LIKE ? ESCAPE '\\'`);
            args.push(`%${query.trim().replaceAll(/[%_\\]/gu, `\\$&`)}%`);
        }
        for (const [column, value] of [[`type`, filter.type], [`lang`, filter.lang], [`author`, filter.author]] as const) {
            if (value !== undefined) {
                where.push(`${column} = ?`);
                args.push(value);
            }
        }
        if (after !== undefined) {
            where.push(`(at < ? OR (at = ? AND id < ?))`);
            args.push(after.at, after.at, after.id);
        }
        return this.db
            .prepare(`SELECT id, author, ref, envelope, at FROM node4_texts WHERE ${where.join(` AND `)} ORDER BY at DESC, id DESC LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }
}
