import { z } from "zod";
import { S2S_CARD_DESCRIPTION_MAX } from "./s2s-directory.js";
import { DROP_BYTES_MAX, DROP_FILES_MAX, DropFileSchema, DropWakeSchema } from "./account-routes.js";
import { ConversationBundleSchema, DiagnosticsAnswerSchema, DiagnosticsQuerySchema } from "./diagnostics.js";
import { AccountReportSchema } from "./issues.js";
import {
    LINK_MAX_HOPS,
    LINK_OPERATE_WAIT_S_MAX,
    LinkAnswerSchema,
    LinkExecSchema,
    LinkExecStatusSchema,
    LinkMessageSchema,
    LinkReadAnswerSchema,
    LinkReadSchema,
    LinkTaskSchema,
    LinkTaskStatusSchema,
    LinkWriteAnswerSchema,
    LinkWriteSchema,
} from "./links.js";
import {
    HybridSigSchema,
    S2sAddressSchema,
    S2sAttestationSchema,
    S2sBase64UrlSchema,
    S2sChatIdSchema,
    S2sClaimsSchema,
    S2sContactScopeSchema,
    S2sFingerprintSchema,
    S2sFingerprintV1Schema,
    S2sFingerprintV2Schema,
    S2sGrantsSchema,
    S2S_NOTE_MAX,
    S2sPersonSchema,
    S2sRecoveryFingerprintSchema,
    S2sRefSchema,
    S2sSigV2Schema,
    SandboxIdentitySchema,
} from "./s2s-identity.js";
import { S2S_FILES_CALLS } from "./s2s-files.js";
import { LIVE_NAME_MAX, LiveCallIdSchema, S2S_LIVE_CALLS } from "./s2s-live.js";

// SANDBOX-TO-SANDBOX, the wire half: the envelope a message travels in, every kind of
// payload it can carry, what the inbox door answers, and the call sessions records and operating go through.
// Re-exported from schemas/s2s.ts.

// The sealed body's cap, in bytes; past it the door answers 413 `too_large` before reading further.
export const S2S_BODY_MAX_BYTES = 16 * 1024 * 1024;
// The same cap as base64url characters, the body field's own length.
export const S2S_BODY_MAX_CHARS = Math.ceil(S2S_BODY_MAX_BYTES / 3) * 4;
// The whole POST /s2s/inbox request: the body and room for the header, the key agreement and the signature.
export const S2S_ENVELOPE_MAX_BYTES = S2S_BODY_MAX_CHARS + 64 * 1024;
// A message's own limits: the drops' file count and bytes, and words.
export const S2S_MESSAGE_FILES_MAX = DROP_FILES_MAX;
export const S2S_MESSAGE_BYTES_MAX = DROP_BYTES_MAX;
export const S2S_MESSAGE_TEXT_MAX = 60_000;
export const S2S_SUBJECT_MAX = 200;
// (2026-12-28) Files past S2S_MESSAGE_BYTES_MAX go ahead of their message, a part to a call (`message.part`), and the
// message names them: as many as a message carries, each at most what an upload into a workspace takes. Every part but a
// file's last is this long, so where one belongs says which it is.
export const S2S_LARGE_FILE_BYTES_MAX = 10 * 1024 * 1024 * 1024;
export const S2S_PART_BYTES = 4 * 1024 * 1024;
// How long an envelope id is remembered, so a retry of one already taken answers 200 and changes nothing.
export const S2S_SEEN_IDS_MS = 30 * 24 * 60 * 60 * 1000;
// How far an envelope's `sentAt` may be from the receiver's clock when it arrives: at most a day behind, at most five
// minutes ahead. The outbox seals afresh at every attempt, so an honest envelope is seconds old; one past either bound is
// refused `replay`, and a day sits well inside the time its id is remembered, so no id is forgotten while it could still be
// taken (2026-11-27).
export const S2S_ENVELOPE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const S2S_ENVELOPE_MAX_AHEAD_MS = 5 * 60 * 1000;
// What a stranger (no contact) may send: contact requests only, this many an hour per address and in all.
export const S2S_STRANGER_REQUESTS_PER_ADDRESS_HOUR = 3;
export const S2S_STRANGER_REQUESTS_PER_HOUR = 30;
// The per-contact minute limit by kind, as the passes had.
export const S2S_PER_MINUTE = { message: 60, report: 30, task: 10 } as const;
// The outbox: retried for a week, `min(30 s · 2^n, 30 min)` unless the far side says Retry-After.
export const S2S_OUTBOX_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const S2S_OUTBOX_BACKOFF_BASE_MS = 30_000;
export const S2S_OUTBOX_BACKOFF_MAX_MS = 30 * 60 * 1000;
// The query parameter an attempt to a contact holding this sandbox's wake grant carries its secret in.
export const S2S_WAKE_QUERY = "wake";
// Calls: the header naming the session, how long a session lives, and how far a call's clock may be from the callee's.
export const S2S_SESSION_HEADER = "x-intentic-s2s-session";
export const S2S_SESSION_TTL_MS = 60 * 60 * 1000;
export const S2S_CALL_SKEW_MS = 2 * 60 * 1000;
// How many reactions one side leaves on one message.
export const S2S_REACTIONS_MAX = 12;
// Somebody writing (`chat.typing`): said again this often while they are, and shown over there this long after it was last
// said, so a lost "stopped" is forgotten by itself and two seconds of a slow network never make it flicker.
export const S2S_TYPING_EVERY_MS = 4_000;
export const S2S_TYPING_SHOWN_MS = 10_000;

// An envelope's id: a UUIDv7, so ids sort by when they were made.
export const S2sEnvelopeIdSchema = z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    .describe("A UUIDv7.");

export const S2S_PAYLOAD_KINDS = [
    "contact.request",
    "contact.accept",
    "contact.update",
    "contact.remove",
    "identity.rotated",
    "message",
    "report",
    "task.request",
    "task.update",
    "task.message",
    "task.answer",
    "task.stop",
    "receipt",
    "attestation.request",
    "attestation.issued",
    "files.changed",
    "message.reactions",
    "message.edit",
    "call",
] as const;
export const S2sPayloadKindSchema = z.enum(S2S_PAYLOAD_KINDS);
export type S2sPayloadKind = z.infer<typeof S2sPayloadKindSchema>;
export const isS2sPayloadKind = (kind: string): kind is S2sPayloadKind => S2S_PAYLOAD_KINDS.some((known) => known === kind);

// The header, in the clear and signed. `kind` is any word here so a kind this build does not know is refused by name
// (422 `unknown_kind`), never misread. Loose, as the identity document is, so a later field still verifies; the type
// names the fields this build knows.
const headerFields = {
    v: z.literal(1),
    id: S2sEnvelopeIdSchema,
    from: S2sAddressSchema.describe("Where the sender is now: its host. Who it is, is `fromFp`."),
    fromFp: S2sFingerprintV1Schema.describe("The key set the sender signed with."),
    to: S2sAddressSchema.describe("Where the sender knows the receiver to be. Whom it is for, is `toFp`."),
    toFp: S2sFingerprintV1Schema.describe("The receiver's key set the body is sealed to: its current one or a kept previous one."),
    kind: z.string().min(1).max(64).describe("The payload's kind (S2S_PAYLOAD_KINDS)."),
    thread: S2sRefSchema.optional().describe("The thread it belongs to, as the sender names it."),
    replyTo: S2sEnvelopeIdSchema.optional().describe("The envelope it answers."),
    as: S2sPersonSchema.optional().describe("The person of a person-scoped contact it travels for."),
    hops: z.number().int().min(0).max(10).describe("How many sandboxes the work it carries already crossed (LINK_MAX_HOPS)."),
    sentAt: z.number().int().nonnegative().describe("When it was sealed, in epoch milliseconds."),
};
// (2026-12-22) The key a sender's current one follows, so a receiver still pinned to that one finds its contact by key, from
// whatever address the envelope came. A hint and no proof: the vouch itself is in the sender's document, which the receiver
// fetches before it believes it. A build from before ignores it.
const follows = z
    .union([S2sFingerprintSchema, S2sRecoveryFingerprintSchema])
    .optional()
    .describe("The key that vouched for the sender's current one: its previous key set's fingerprint, or its recovery key's. Absent for a first key.");
// s2s/2's (2026-12-01) names s2s/2 key sets on both sides, and the key the sender's follows.
const headerV2Fields = {
    ...headerFields,
    v: z.literal(2),
    fromFp: S2sFingerprintV2Schema.describe("The key set the sender signed with."),
    toFp: S2sFingerprintV2Schema.describe("The receiver's key set the body is sealed to: its current one or a kept previous one."),
    follows,
};
export const S2sEnvelopeHeaderV1Schema = z.looseObject(headerFields);
export type S2sEnvelopeHeaderV1 = z.infer<z.ZodObject<typeof headerFields>>;
export const S2sEnvelopeHeaderV2Schema = z.looseObject(headerV2Fields);
export type S2sEnvelopeHeaderV2 = z.infer<z.ZodObject<typeof headerV2Fields>>;
export type S2sEnvelopeHeader = S2sEnvelopeHeaderV1 | S2sEnvelopeHeaderV2;

// s2s/1's hybrid key agreement to the receiver's key set: an ephemeral X25519 key, an ML-KEM-768 ciphertext, the AEAD nonce.
export const S2sEncSchema = z.object({
    x25519: S2sBase64UrlSchema.describe("The sender's ephemeral X25519 public key, 32 bytes."),
    mlkem768: S2sBase64UrlSchema.describe("The ML-KEM-768 ciphertext to the receiver's key, 1088 bytes."),
    nonce: S2sBase64UrlSchema.describe("The AES-256-GCM nonce, 12 bytes."),
});
export type S2sEnc = z.infer<typeof S2sEncSchema>;
// s2s/2's: one hkem/1 encapsulation to the receiver's key, and the AEAD nonce.
export const S2sEncV2Schema = z.object({
    hkem: S2sBase64UrlSchema.describe("The hkem/1 encapsulation: the sender's ephemeral X25519 key, then the ML-KEM-1024 ciphertext, 1600 bytes."),
    nonce: S2sBase64UrlSchema.describe("The AES-256-GCM nonce, 12 bytes."),
});
export type S2sEncV2 = z.infer<typeof S2sEncV2Schema>;

const envelopeBody = S2sBase64UrlSchema.max(S2S_BODY_MAX_CHARS).describe("The payload as JSON, sealed with AES-256-GCM; the tag at its end.");
const envelopeFields = {
    ...headerFields,
    enc: S2sEncSchema,
    body: envelopeBody,
    sig: HybridSigSchema.describe("The sender's signature over the canonical header, `enc` and `body`."),
};
const envelopeV2Fields = {
    ...headerV2Fields,
    enc: S2sEncV2Schema,
    body: envelopeBody,
    sig: S2sSigV2Schema.describe("The sender's hsig/1 signature over the canonical header, `enc` and `body`."),
};
export const S2sEnvelopeV1Schema = z.looseObject(envelopeFields).describe("One signed, encrypted message between two sandboxes under s2s/1.");
export type S2sEnvelopeV1 = z.infer<z.ZodObject<typeof envelopeFields>>;
export const S2sEnvelopeV2Schema = z.looseObject(envelopeV2Fields).describe("One signed, encrypted message between two sandboxes under s2s/2.");
export type S2sEnvelopeV2 = z.infer<z.ZodObject<typeof envelopeV2Fields>>;
// Either, by its `v`. The inbox door takes only s2s/2 (an s2s/1 one is refused, naming the update its sender needs); an
// s2s/1 envelope is still read where it was kept as it arrived.
export const S2sEnvelopeSchema = z
    .discriminatedUnion("v", [S2sEnvelopeV2Schema, S2sEnvelopeV1Schema])
    .describe("One signed, encrypted message between two sandboxes (POST /s2s/inbox).");
export type S2sEnvelope = S2sEnvelopeV1 | S2sEnvelopeV2;

/* PAYLOADS: the body, once opened, by kind. */

// A message's file, whole: its own name (never a path) and its bytes in base64, as a drop carried them.
export const S2sAttachmentSchema = DropFileSchema;
export type S2sAttachment = z.infer<typeof S2sAttachmentSchema>;

// A file too big to ride in the message: its own name and how long it is.
export const S2sLargeFileSchema = DropFileSchema.pick({ name: true }).extend({ size: z.number().int().nonnegative().max(S2S_LARGE_FILE_BYTES_MAX) });
export type S2sLargeFile = z.infer<typeof S2sLargeFileSchema>;

const wakeSecret = z.string().min(32).max(200).describe("This sandbox's wake secret, handed to a contact it grants `wake`.");
const taskRef = S2sRefSchema.describe("The task, by the asking side's own request id for it (LinkTask `requestId`).");

export const S2sContactRequestSchema = z.object({
    kind: z.literal("contact.request"),
    document: SandboxIdentitySchema.describe("The asking sandbox's identity; the receiver confirms it by fetching it from the claimed address."),
    note: z.string().max(S2S_NOTE_MAX).optional().describe("Why it asks, in its own words."),
    grants: S2sGrantsSchema.describe("What the asking sandbox gives the receiver, informational there."),
    scope: S2sContactScopeSchema,
    wake: wakeSecret.optional(),
});
export const S2sContactAcceptSchema = z.object({
    kind: z.literal("contact.accept"),
    document: SandboxIdentitySchema,
    grants: S2sGrantsSchema.describe("What the accepting sandbox gives the asking one."),
    wake: wakeSecret.optional(),
});
// This travels only to a contact given control, never in the identity document. The inbox accepts
// longer text on the wire and cuts it down before it becomes part of a contact.
export const S2S_ABOUT_PROJECTS_MAX = 20;
export const S2S_ABOUT_PROJECT_MAX = 120;
const about = z.object({ description: z.string().optional(), projects: z.array(z.string()) });
export const S2sContactAboutSchema = about.extend({
    description: z.string().max(S2S_CARD_DESCRIPTION_MAX).optional(),
    projects: z.array(z.string().max(S2S_ABOUT_PROJECT_MAX)).max(S2S_ABOUT_PROJECTS_MAX),
});
export type S2sContactAbout = z.infer<typeof S2sContactAboutSchema>;

export const S2sContactUpdateSchema = z.object({
    kind: z.literal("contact.update"),
    about: about.optional(),
    grants: S2sGrantsSchema.optional().describe("The grants as they are now, when they changed."),
    wake: wakeSecret.nullable().optional().describe("A new wake secret, or null when the grant was taken away."),
});
export const S2sContactRemoveSchema = z.object({
    kind: z.literal("contact.remove"),
    reason: z.string().max(S2S_NOTE_MAX).optional(),
});
export const S2sIdentityRotatedSchema = z.object({
    kind: z.literal("identity.rotated"),
    document: SandboxIdentitySchema.describe(
        "The sandbox's document as it is now: a new key, its `prev` signed by the key the contact pinned or by the recovery key, or (2026-12-22) the same key at a new address.",
    ),
});
export const S2sMessagePayloadSchema = z.object({
    kind: z.literal("message"),
    subject: z.string().max(S2S_SUBJECT_MAX).optional(),
    text: z.string().max(S2S_MESSAGE_TEXT_MAX),
    attachments: z.array(S2sAttachmentSchema).max(S2S_MESSAGE_FILES_MAX).default([]),
    // (2026-12-28) Its files that went ahead of it, by where each stands in `message.part`'s `file`. Never sent to a build from
    // before them, which refuses the parts and so never sees the message.
    large: z
        .array(S2sLargeFileSchema)
        .max(S2S_MESSAGE_FILES_MAX)
        .optional()
        .describe("Files too big for the message, which the receiver already holds from `message.part` calls naming this envelope."),
    // (2026-12-20) A task's files back: what its report's words cannot carry. A build from before reads the message without it.
    task: taskRef
        .optional()
        .describe("The task it answers, when a task's own conversation sent it to the sandbox that handed that task over: the receiver's request id for it."),
    // (2026-12-21) What a drop's `?wake=` asked for. A build from before files the message and wakes nothing. Kept beside
    // `toChat` for a build from before that one, which reads this alone, and only over a person's contact.
    wake: DropWakeSchema.optional().describe("`toChat` as a build from before 2026-12-31 reads it: over a person's contact alone, and only while a turn of the chat runs."),
    // (2026-12-31) A build from before files the message and says it into no chat.
    toChat: S2sChatIdSchema.optional().describe("The chat in the receiving sandbox it is for, by its id there; absent, the chat there it answers."),
    fromChat: S2sChatIdSchema.optional().describe("The chat it was sent from, by its id in the sending sandbox: what `toChat` names to write to that one. Absent for one a person sent."),
});
// One emoji and nothing else, so a reaction can never carry a contact's words onto the page: a flag, a keycap, or a
// pictograph with its skin tone, its variation and what it is joined with.
const ONE_EMOJI =
    /^(?:\p{Regional_Indicator}{2}|[#*0-9]\u{FE0F}?\u{20E3}|\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u{200D}\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]*)*)$/u;
export const S2sEmojiSchema = z.string().min(1).max(32).regex(ONE_EMOJI, "one emoji").describe("One emoji.");

// (2026-12-22) What changes a message already sent, each naming it by its envelope's id, which both sides file it under.
// Each carries the whole of what it sets and when that was set (`at`, the sender's clock), never a step from what was there:
// the outbox retries, so two may arrive the other way round, and the receiver keeps the later. A build from before them
// refuses the kind (`unknown_kind`), which ends the send and is said on the message here.
const changeOf = {
    of: S2sEnvelopeIdSchema.describe("The message it is about."),
    at: z.number().int().nonnegative().describe("When it was made, by the sender's clock: of two about one message, the later stands."),
};
export const S2sMessageReactionsSchema = z.object({
    kind: z.literal("message.reactions"),
    ...changeOf,
    emojis: z.array(S2sEmojiSchema).max(S2S_REACTIONS_MAX).describe("Every reaction the sender's side has on that message now; none takes them all back."),
});
export const S2sMessageEditSchema = z.object({
    kind: z.literal("message.edit"),
    ...changeOf,
    text: z.string().max(S2S_MESSAGE_TEXT_MAX).describe("The words the sender's own message carries from now on. Its files stay as they were."),
});
// (2026-12-27) A live call (s2s-live.ts) that never rang there, since the receiver's sandbox could not be reached while it
// was tried: filed as missed once it can be. One that rang leaves its line there by itself, with no envelope.
export const S2sCallMissedSchema = z.object({
    kind: z.literal("call"),
    call: LiveCallIdSchema,
    by: z.string().min(1).max(LIVE_NAME_MAX).describe("Who called."),
    video: z.boolean(),
    at: z.number().int().nonnegative().describe("When, by the sender's clock."),
});
// A problem report, the account report's own fields (schemas/issues.ts), handed to the issues extension as before, and the
// project it is about, which a pass used to carry.
export const S2sReportPayloadSchema = AccountReportSchema.extend({
    kind: z.literal("report"),
    project: z.string().min(1).max(200).describe("The project it is about, as the receiving sandbox claims it (github.com/owner/repo)."),
});
// A task, the link task's own fields (schemas/links.ts).
export const S2sTaskRequestSchema = LinkTaskSchema.extend({ kind: z.literal("task.request") });
export const S2sTaskUpdateSchema = z.object({ kind: z.literal("task.update"), task: taskRef, status: LinkTaskStatusSchema });
export const S2sTaskMessageSchema = z.object({ kind: z.literal("task.message"), task: taskRef, message: LinkMessageSchema });
export const S2sTaskAnswerSchema = z.object({ kind: z.literal("task.answer"), task: taskRef, answer: LinkAnswerSchema });
export const S2sTaskStopSchema = z.object({ kind: z.literal("task.stop"), task: taskRef });
export const S2sReceiptSchema = z.object({
    kind: z.literal("receipt"),
    of: S2sEnvelopeIdSchema.describe("The envelope it is about."),
    read: z.boolean().describe("A person (or the turn acting for one) read it."),
    at: z.number().int().nonnegative(),
});

// Attestations, under the contact's `message` grant and between sandbox-scoped contacts only, since each is the sandbox
// speaking as itself. Neither is acted on when it arrives: it waits in the contact's thread for a person there, who
// issues a vouch for a request or adds an issued one to the identity. A request: the sandbox asks the contact to vouch
// for it, with the claims it hopes for. The issuer signs what it decides.
export const S2sAttestationRequestSchema = z.object({
    kind: z.literal("attestation.request"),
    claims: S2sClaimsSchema.describe("The claims it asks to be vouched for, in its own words."),
    note: z.string().max(S2S_NOTE_MAX).optional().describe("Why it asks, or how the contact could check."),
});
// An issued one: the contact's signed vouch for this sandbox, sent by its issuer; the envelope's `replyTo` names the
// request it answers, when it answers one.
// Shared files moved (s2s-files.ts): sent by the sandbox that shares them to each contact it gives the `files` grant,
// whenever something changed under those folders, at most one waiting at a time. It says nothing of what changed, so it
// tells a contact nothing it may not read: the contact asks again (`files.list`) and its mirror catches up.
export const S2sFilesChangedSchema = z.object({ kind: z.literal("files.changed") });

export const S2sAttestationIssuedSchema = z.object({
    kind: z.literal("attestation.issued"),
    attestation: S2sAttestationSchema.describe("The attestation, signed by the sender about the receiver."),
    note: z.string().max(S2S_NOTE_MAX).optional(),
});

/**
 * The line a thread files an attestation's message under: the note it came with, else its claims by name ("kind:
 * organisation, country: PL"). The daemon writes it; the editor, which draws the claims themselves, leaves out a line
 * that is only them.
 */
export const attestationText = (claims: Readonly<Record<string, string | number | boolean>>, note?: string): string => {
    if (note !== undefined && note.trim() !== "") {
        return note;
    }
    const named = Object.entries(claims).map(([name, value]) => `${name}: ${String(value)}`);
    return named.length === 0 ? "No claims named." : named.join(", ");
};

export const S2sPayloadSchema = z.discriminatedUnion("kind", [
    S2sContactRequestSchema,
    S2sContactAcceptSchema,
    S2sContactUpdateSchema,
    S2sContactRemoveSchema,
    S2sIdentityRotatedSchema,
    S2sMessagePayloadSchema,
    S2sReportPayloadSchema,
    S2sTaskRequestSchema,
    S2sTaskUpdateSchema,
    S2sTaskMessageSchema,
    S2sTaskAnswerSchema,
    S2sTaskStopSchema,
    S2sReceiptSchema,
    S2sAttestationRequestSchema,
    S2sAttestationIssuedSchema,
    S2sFilesChangedSchema,
    S2sMessageReactionsSchema,
    S2sMessageEditSchema,
    S2sCallMissedSchema,
]);
export type S2sPayload = z.infer<typeof S2sPayloadSchema>;
export type S2sPayloadOf<K extends S2sPayloadKind> = Extract<S2sPayload, { readonly kind: K }>;

/* THE INBOX DOOR's answers. */

export const S2sInboxAcceptedSchema = z.object({
    ok: z.literal(true),
    id: S2sEnvelopeIdSchema,
    duplicate: z.boolean().optional().describe("It had already arrived; nothing changed."),
});
export type S2sInboxAccepted = z.infer<typeof S2sInboxAcceptedSchema>;

// Why a door refused, with the status it answers. A blocked sender is never told: it is answered as if accepted.
export const S2S_REFUSAL_CODES = [
    "malformed",
    "signature",
    "not_contact",
    "grant",
    "floor",
    "key_changed",
    "unconfirmed",
    "recipient",
    "hops",
    "too_large",
    "unknown_kind",
    "rate",
    "unready",
    "version",
    "task",
    "session",
    "replay",
] as const;
export const S2sRefusalCodeSchema = z
    .enum(S2S_REFUSAL_CODES)
    .describe(
        "malformed: not an envelope, or a session request of s2s/1, which a sandbox on s2s/2 no longer opens (its caller needs an update). signature: it does not verify against the pinned key. not_contact: a stranger may only ask to be one. grant: the contact lacks the grant for this kind. floor: a person-scoped contact's person is not on the roster above the kind's floor. key_changed: held until a person trusts the new key. unconfirmed: a request's document is not what its address serves. recipient: sealed to no key this sandbox holds (the sender looks for where its contact went, and keeps the envelope). hops: crossed too many sandboxes. too_large: past the size cap. unknown_kind: a kind this build does not know. rate: past the per-contact minute limit (retried). unready: nothing here takes this kind yet (retried). version: an envelope of s2s/1, which a sandbox on s2s/2 no longer takes: its sender needs an update, and keeps the envelope until then (retried, so it goes once the sender seals it under s2s/2). task: the task cannot be taken or acted on as asked (no such task, one not allowed yet or declined, the task grant's hourly turns spent), in words, never retried. session: a call names no session this sandbox holds (it expired, this sandbox restarted, or a key changed since it opened): open a new one. replay: a call or session request outside the clock window, or one seen before; an envelope sealed more than a day before it arrived or more than five minutes ahead of the receiver's clock.",
    );
export type S2sRefusalCode = z.infer<typeof S2sRefusalCodeSchema>;
// 403, 409 and 422 end a send at once; 429 and 503 are tried again. Never 401, which a sender reads as a daemon too old
// for the door.
export const S2S_REFUSAL_STATUS = {
    malformed: 400,
    signature: 403,
    not_contact: 403,
    grant: 403,
    floor: 403,
    key_changed: 403,
    unconfirmed: 403,
    recipient: 409,
    hops: 409,
    too_large: 413,
    unknown_kind: 422,
    rate: 429,
    unready: 503,
    version: 503,
    task: 409,
    session: 409,
    replay: 409,
} as const satisfies Record<S2sRefusalCode, number>;
export const S2sRefusalSchema = z.object({
    error: z.string().describe("Why, in words a person can act on."),
    code: S2sRefusalCodeSchema,
});
export type S2sRefusal = z.infer<typeof S2sRefusalSchema>;

/* CALLS: records, operating, shared files, who is writing and what sets up a live call, request and response under a session key; nothing stored or retried. */

// POST /s2s/session: a fresh key agreement to the callee's key, signed by the caller. Loose for the same reason as the
// envelope header: the signature covers every field.
const sessionOpenFields = {
    v: z.literal(1),
    from: S2sAddressSchema,
    fromFp: S2sFingerprintV1Schema,
    to: S2sAddressSchema,
    toFp: S2sFingerprintV1Schema,
    as: S2sPersonSchema.optional().describe("The person of a person-scoped contact the calls are for."),
    at: z.number().int().nonnegative().describe("When it was made, in epoch milliseconds; within S2S_CALL_SKEW_MS of the callee's clock."),
    nonce: S2sBase64UrlSchema.describe("16 random bytes."),
    enc: S2sEncSchema.omit({ nonce: true }),
    sig: HybridSigSchema.describe("The caller's signature over the canonical request without `sig`."),
};
const sessionOpenV2Fields = {
    ...sessionOpenFields,
    v: z.literal(2),
    fromFp: S2sFingerprintV2Schema,
    toFp: S2sFingerprintV2Schema,
    follows,
    enc: S2sEncV2Schema.omit({ nonce: true }),
    sig: S2sSigV2Schema.describe("The caller's hsig/1 signature over the canonical request without `sig`."),
};
export const S2sSessionOpenV1Schema = z.looseObject(sessionOpenFields);
export type S2sSessionOpenV1 = z.infer<z.ZodObject<typeof sessionOpenFields>>;
export const S2sSessionOpenV2Schema = z.looseObject(sessionOpenV2Fields);
export type S2sSessionOpenV2 = z.infer<z.ZodObject<typeof sessionOpenV2Fields>>;
// Either, by its `v`; the door opens only s2s/2 sessions, and refuses an s2s/1 request naming the update its caller needs.
export const S2sSessionOpenSchema = z.discriminatedUnion("v", [S2sSessionOpenV2Schema, S2sSessionOpenV1Schema]);
export type S2sSessionOpen = S2sSessionOpenV1 | S2sSessionOpenV2;

export const S2sSessionAnswerSchema = z.object({
    session: S2sRefSchema.describe("The session's id, sent back in x-intentic-s2s-session on every call."),
    expiresAt: z.number().int().describe("When the callee forgets it, in epoch milliseconds."),
    confirm: S2sBase64UrlSchema.describe("HMAC-SHA256 under the session key over the session id: the callee derived the same key."),
});
export type S2sSessionAnswer = z.infer<typeof S2sSessionAnswerSchema>;

// What a sealed answer opens to: the method's status and what it answered, its output (S2S_CALLS) at 200 and a refusal in
// words (`error`, or the fleet reads' own `message`) otherwise. Sealed whole, so the edge reads no more of an answer than
// that one came back.
export const S2sCallAnswerSchema = z.object({
    status: z.number().int().min(200).max(599).describe("The method's own status: 200, or why it refused (404 nothing by that name, 409, 429, 503)."),
    body: z.unknown().describe("The method's output at 200; a refusal in words otherwise."),
});
export type S2sCallAnswer = z.infer<typeof S2sCallAnswerSchema>;

// A call's body or its answer, sealed under the session key with a fresh nonce.
export const S2sCallSealedSchema = z.object({
    at: z.number().int().nonnegative().describe("When it was sealed, in epoch milliseconds."),
    nonce: S2sBase64UrlSchema.describe("12 random bytes, never seen before in the session."),
    body: S2sBase64UrlSchema.max(S2S_BODY_MAX_CHARS).describe("The method's input or answer as JSON, AES-256-GCM sealed."),
});
export type S2sCallSealed = z.infer<typeof S2sCallSealedSchema>;

export const S2S_CALL_METHODS = [
    "records.fleet",
    "records.show",
    "records.bundle",
    "records.diagnostics",
    "operate.exec",
    "operate.status",
    "operate.stop",
    "operate.read",
    "operate.write",
    "task.watch",
    "files.list",
    "files.read",
    "files.search",
    "files.write",
    "message.part",
    "chat.typing",
    "live.ring",
    "live.join",
    "live.say",
    "live.seats",
] as const;
export const S2sCallMethodSchema = z.enum(S2S_CALL_METHODS);
export type S2sCallMethod = z.infer<typeof S2sCallMethodSchema>;

const handle = z.string().min(1).max(200).describe("A conversation, by handle or id, as `agents show` takes it.");
// The rest of a fleet read's query, as `agents ls|find|show` spell it over HTTP (limit, all, repo, owner, transcript, last,
// grep, message, raw, stored, diff…).
const fleetQuery = z.record(z.string().max(40), z.string().max(2000)).optional().describe("The read's other query parameters, as `agents ls|show` send them.");
// The fleet reads answer what the `agents` command's own routes answer, which share no schema yet.
const FleetAnswerSchema = z.record(z.string(), z.unknown()).describe("What `agents ls|find|show` answers here.");

const commandId = z.string().min(1).max(100).describe("The command, by the id operate.exec answered.");
export const S2sOperateStatusInputSchema = z.object({
    id: commandId,
    waitS: z.number().int().min(0).max(LINK_OPERATE_WAIT_S_MAX).optional().describe("Hold the call this long for it to end."),
});
export const S2sTaskWatchInputSchema = z.object({
    task: taskRef,
    after: z.number().int().nonnegative().optional().describe("Answer once the status's version moves past this one."),
    waitS: z.number().int().min(0).max(25).optional(),
});

// One part of a file that goes ahead of its message (S2S_PART_BYTES). A call with no `data` asks how much is held, which is
// where a sending cut off goes on from; so is one whose `at` is not where the file ends so far.
export const S2sMessagePartSchema = z.object({
    message: S2sEnvelopeIdSchema.describe("The envelope the message will come in."),
    file: z.number().int().min(0).max(S2S_MESSAGE_FILES_MAX - 1).describe("Which of the message's `large` files."),
    size: S2sLargeFileSchema.shape.size.describe("The whole file's."),
    at: z.number().int().nonnegative().describe("Where the part goes, in bytes."),
    data: z.string().max(Math.ceil(S2S_PART_BYTES / 3) * 4).optional().describe("The part, base64."),
});
export type S2sMessagePart = z.infer<typeof S2sMessagePartSchema>;

// Each method's input and answer, opened from the sealed call and answer.
export const S2S_CALLS = {
    "records.fleet": { grant: "records", input: z.object({ q: z.string().max(200).optional(), query: fleetQuery }), output: FleetAnswerSchema },
    "records.show": { grant: "records", input: z.object({ handle, query: fleetQuery }), output: FleetAnswerSchema },
    "records.bundle": { grant: "records", input: z.object({ handle }), output: ConversationBundleSchema },
    "records.diagnostics": { grant: "records", input: DiagnosticsQuerySchema, output: DiagnosticsAnswerSchema },
    "operate.exec": { grant: "operate", input: LinkExecSchema, output: LinkExecStatusSchema },
    "operate.status": { grant: "operate", input: S2sOperateStatusInputSchema, output: LinkExecStatusSchema },
    "operate.stop": { grant: "operate", input: z.object({ id: commandId }), output: LinkExecStatusSchema },
    "operate.read": { grant: "operate", input: LinkReadSchema, output: LinkReadAnswerSchema },
    "operate.write": { grant: "operate", input: LinkWriteSchema, output: LinkWriteAnswerSchema },
    "task.watch": { grant: "task", input: S2sTaskWatchInputSchema, output: LinkTaskStatusSchema },
    ...S2S_FILES_CALLS,
    "message.part": { grant: "message", input: S2sMessagePartSchema, output: z.object({ held: z.number().int().nonnegative().describe("How much of the file the receiver has, from its start.") }) },
    // (2026-12-22) Somebody there is writing to this sandbox, or stopped. A call and not an envelope: it is worth something for
    // seconds, so it is never stored, retried or a reason to wake a sleeping sandbox.
    "chat.typing": { grant: "message", input: z.object({ on: z.boolean() }), output: z.object({ ok: z.literal(true) }) },
    ...S2S_LIVE_CALLS,
} as const satisfies Record<S2sCallMethod, { readonly grant: "records" | "operate" | "task" | "files" | "message"; readonly input: z.ZodType; readonly output: z.ZodType }>;
export type S2sCallInput<M extends S2sCallMethod> = z.input<(typeof S2S_CALLS)[M]["input"]>;
export type S2sCallOutput<M extends S2sCallMethod> = z.output<(typeof S2S_CALLS)[M]["output"]>;

// LINK_MAX_HOPS, under the name the inbox's hop check reads.
export const S2S_MAX_HOPS = LINK_MAX_HOPS;
