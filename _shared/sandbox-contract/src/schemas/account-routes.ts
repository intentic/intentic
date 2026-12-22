import { z } from "zod";

// A DROP (2026-11-24, docs/architecture/account-routing.md): a note and files one of a person's sandboxes hands another
// that person is in, starting no turn. Bounded so one drop is one POST.
export const DROP_NOTE_MAX = 4_000;
export const DROP_FILES_MAX = 20;
export const DROP_BYTES_MAX = 10 * 1024 * 1024;
// A file's own name, never a path: it lands in the drop's folder as itself.
const DropFileNameSchema = z
    .string()
    .min(1)
    .max(200)
    .refine((name) => !/[/\\\0]/u.test(name) && name !== "." && name !== "..", "a file's own name, without a directory");
const DropNoteSchema = z.string().max(DROP_NOTE_MAX);
// A conversation as the receiving sandbox names its own: one of the person's, which the note is queued into.
export const DropWakeSchema = z.string().min(1).max(120);
// One file: its name and its bytes in base64.
export const DropFileSchema = z.object({ name: DropFileNameSchema, data: z.string() });

// The loopback send (`contacts send` to a sandbox that is no contact by that name): the target sandbox by name or id, and
// the files as the command read them. The command reads them itself, as the agent, so the daemon never opens a path an
// agent names (its own state included).
export const DropSendSchema = z.object({
    sandbox: z.string().trim().min(1).max(120),
    files: z.array(DropFileSchema).max(DROP_FILES_MAX).default([]),
    note: DropNoteSchema.optional(),
    wake: DropWakeSchema.optional().describe("Queue the note into this conversation of the person's there, while a turn of it runs."),
});
export type DropSend = z.infer<typeof DropSendSchema>;

// What the send came to: the message's first attempt, or the person's card it raised instead of sending.
export const DropSendOutcomeSchema = z.discriminatedUnion("state", [
    z.object({ state: z.literal("delivered"), to: z.string(), id: z.string() }),
    z.object({ state: z.literal("queued"), to: z.string().optional(), reason: z.string(), times: z.number() }),
    z.object({ state: z.literal("refused"), reason: z.string() }),
    z.object({ state: z.literal("asked"), reason: z.string(), needId: z.string() }),
]);
export type DropSendOutcome = z.infer<typeof DropSendOutcomeSchema>;

// compat(daemon<1.437.0): the wire a sandbox from before contacts drops over (`POST /account/drop`,
// `?wake=<conversation>`): one JSON body, every file's bytes in base64 beside its name. The sender's drop id makes a retry
// land once. This sandbox's own drops are messages (`S2sMessagePayloadSchema`).
export const DropBodySchema = z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/u),
    note: DropNoteSchema.optional(),
    conversationId: z.string().max(120).optional().describe("The sending conversation, for the record; display only."),
    files: z.array(DropFileSchema).max(DROP_FILES_MAX),
});
export type DropBody = z.infer<typeof DropBodySchema>;
// Base64 is four bytes for three, plus the note and the names.
export const DROP_BODY_MAX = Math.ceil((DROP_BYTES_MAX * 4) / 3) + 256 * 1024;
export const DropAcceptedSchema = z.object({ ok: z.literal(true), id: z.string(), woke: z.boolean().optional() });

// One drop as the receiving sandbox files it: who sent it, as whom, and what it carried.
export const ReceivedDropSchema = z.object({
    id: z.string(),
    from: z.object({ sandboxId: z.string(), sandboxName: z.string() }),
    person: z.string(),
    // Set when the two sandboxes are not in one organisation, as the pass said (a side in none is absent).
    crossesOrg: z
        .object({ from: z.object({ id: z.string(), name: z.string() }).optional(), to: z.object({ id: z.string(), name: z.string() }).optional() })
        .optional(),
    note: z.string().optional(),
    files: z.array(z.object({ name: z.string(), size: z.number() })),
    receivedAt: z.number(),
});
export type ReceivedDrop = z.infer<typeof ReceivedDropSchema>;
// Taking what another sandbox handed over copies its files into a folder of the workspace (workspace-relative, or absolute under it).
export const DropTakeSchema = z.object({ dest: z.string().min(1).max(1000) });
export type DropTake = z.infer<typeof DropTakeSchema>;
export const DropTakenSchema = z.object({ dest: z.string(), files: z.array(z.string()) });
export type DropTaken = z.infer<typeof DropTakenSchema>;
