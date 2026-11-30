import { S2sAddressSchema, S2sEnvelopeIdSchema, S2sPayloadSchema, S2sPersonSchema, S2sRefSchema, SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";

// AN OUTBOX ENTRY (outbox.ts), as s2s.db keeps it (outbox-rows.ts) and as builds before it kept one file each.

const RecipientSchema = z.object({
    address: S2sAddressSchema,
    document: SandboxIdentitySchema,
    as: S2sPersonSchema.optional(),
});
export type OutboxRecipient = z.infer<typeof RecipientSchema>;

export const OutboxEntrySchema = z.object({
    contact: S2sRefSchema,
    // Who it goes to as it was when filed: a removal still reaches a contact whose row is already gone.
    recipient: RecipientSchema,
    // The payload, a message's files aside (`staged`); documents and wake secrets are filled in afresh at each seal.
    payload: S2sPayloadSchema,
    thread: S2sRefSchema.optional().describe("The thread's id on the wire."),
    replyTo: S2sEnvelopeIdSchema.optional(),
    hops: z.number().int().min(0).max(10),
    staged: z.array(z.string()).optional(),
    state: z.enum(["waiting", "undelivered"]),
    firstAt: z.number().int(),
    attempts: z.number().int().min(0),
    nextAt: z.number().int(),
    lastError: z.string().max(500).optional(),
    endedAt: z.number().int().optional(),
});
export type OutboxEntry = z.infer<typeof OutboxEntrySchema> & { readonly id: string };

// The entries as files, one each, as builds before s2s.db kept them: read only by the step that moves them into the
// database (store/s2s-import.ts).
export const s2sOutboxDocument = defineDocument({
    root: "history",
    path: "s2s-outbox/",
    // Left out of a bundle: s2s.db's snapshot carries what waits, and these files are plain.
    portability: "derived",
    directory: true,
    schema: OutboxEntrySchema,
});
