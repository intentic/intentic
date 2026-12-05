import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, ERASES_MAX, ErasureSchema, RecordKeySchema, RecordSchema } from "@intentic/network-protocol";
import { z } from "zod";
import type { EnvelopeChoice } from "./writer.js";

/* WHAT WAITS ON THE NODE (schema.ts NODE3_MIGRATION): the drafts a person has not said yes to yet, and the deliveries
   still to send. Beside the envelopes (node-store.ts), on the same database. */

export type CosignMode = `offered` | `required`;

// What an envelope draft chooses, before the device takes its count and clock.
const ChoiceSchema: z.ZodType<Choice> = z.object({
    op: z.enum([`put`, `del`]),
    key: RecordKeySchema,
    record: RecordSchema.optional(),
    erases: z.array(ErasureSchema).max(ERASES_MAX).optional(),
});
export type Choice = Omit<EnvelopeChoice, `cosign`>;

export interface NodeDraft {
    readonly id: string;
    readonly choice: Choice;
    readonly digest: string;
    readonly cosign: CosignMode;
    readonly createdAt: number;
    // The envelope a yes wrote.
    readonly done?: string | undefined;
}

export interface OutboxRow {
    readonly id: number;
    readonly envelope: string;
    readonly recipient: string;
    readonly attempts: number;
    readonly nextAt: number;
    readonly lastError: string | null;
    readonly createdAt: number;
    readonly doneAt: number | null;
    readonly outcome: string | null;
}

const OutboxRowSchema = z.object({
    id: z.number(),
    envelope: z.string(),
    recipient: z.string(),
    attempts: z.number(),
    nextAt: z.number(),
    lastError: z.string().nullable(),
    createdAt: z.number(),
    doneAt: z.number().nullable(),
    outcome: z.string().nullable(),
});

export class NodeQueue {
    constructor(private readonly db: DatabaseSync) {}

    // ---- drafts waiting for a yes

    saveDraft(draft: NodeDraft): void {
        this.db.prepare(`INSERT INTO node3_drafts(id, choice, digest, cosign, createdAt) VALUES (?, ?, ?, ?, ?)`).run(draft.id, canonicalJson(draft.choice), draft.digest, draft.cosign, draft.createdAt);
    }

    draft(id: string): NodeDraft | undefined {
        const row = this.db.prepare(`SELECT id, choice, digest, cosign, createdAt, done FROM node3_drafts WHERE id = ?`).get(id);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ id: z.string(), choice: z.string(), digest: z.string(), cosign: z.enum([`offered`, `required`]), createdAt: z.number(), done: z.string().nullable() }).parse(row);
        return { id: parsed.id, choice: ChoiceSchema.parse(JSON.parse(parsed.choice)), digest: parsed.digest, cosign: parsed.cosign, createdAt: parsed.createdAt, done: parsed.done ?? undefined };
    }

    // The drafts still waiting for a yes, newest first.
    waiting(): NodeDraft[] {
        return this.db
            .prepare(`SELECT id FROM node3_drafts WHERE done IS NULL ORDER BY createdAt DESC, id LIMIT 100`)
            .all()
            .flatMap((row) => this.draft(z.object({ id: z.string() }).parse(row).id) ?? []);
    }

    markDone(id: string, envelope: string): void {
        this.db.prepare(`UPDATE node3_drafts SET done = ? WHERE id = ?`).run(envelope, id);
    }

    // ---- deliveries to send

    enqueue(envelope: string, recipient: string, at: number): void {
        this.db.prepare(`INSERT OR IGNORE INTO node3_outbox(envelope, recipient, nextAt, createdAt) VALUES (?, ?, ?, ?)`).run(envelope, recipient, at, at);
    }

    due(now: number, limit: number): OutboxRow[] {
        return this.db
            .prepare(`SELECT * FROM node3_outbox WHERE doneAt IS NULL AND nextAt <= ? ORDER BY nextAt, id LIMIT ?`)
            .all(now, limit)
            .map((row) => OutboxRowSchema.parse(row));
    }

    outbox(): OutboxRow[] {
        return this.db
            .prepare(`SELECT * FROM node3_outbox ORDER BY id DESC LIMIT 200`)
            .all()
            .map((row) => OutboxRowSchema.parse(row));
    }

    // The earliest time a delivery waits for, or undefined when none waits.
    nextDue(): number | undefined {
        const row = this.db.prepare(`SELECT MIN(nextAt) AS at FROM node3_outbox WHERE doneAt IS NULL`).get();
        return z.object({ at: z.number().nullable() }).parse(row).at ?? undefined;
    }

    // One try of a delivery came to this: done (accepted, or refused for good), or tried again at `nextAt`.
    settleDelivery(id: number, outcome: { readonly done: true; readonly at: number; readonly outcome: string; readonly error?: string | undefined } | { readonly done: false; readonly nextAt: number; readonly error: string }): void {
        if (outcome.done) {
            this.db.prepare(`UPDATE node3_outbox SET attempts = attempts + 1, doneAt = ?, outcome = ?, lastError = ? WHERE id = ?`).run(outcome.at, outcome.outcome, outcome.error ?? null, id);
        } else {
            this.db.prepare(`UPDATE node3_outbox SET attempts = attempts + 1, nextAt = ?, lastError = ? WHERE id = ?`).run(outcome.nextAt, outcome.error, id);
        }
    }
}
