import { z } from "zod";

/* SHARED LINKS (2026-12-14): a copy of a file, a folder or a conversation that a sandbox encrypted (ishare/1,
 * @intentic/sandbox-contract/crypto) and handed to the platform, so a link keeps opening while the sandbox is off. The
 * platform stores blobs it cannot read: the key is in the link's fragment, which no browser sends. It knows who shared,
 * how big, when, who may open it and how often it was opened; never the title or a byte of the content, unless the
 * owner turned on "email me when it's opened", which sends the label that email names.
 *
 * Two audiences:
 * - the sharing sandbox, under its connect token (PLATFORM_INGRESS's share* routes), which creates, uploads, commits,
 *   changes and removes its own shares and reads their counts;
 * - a recipient's browser on the share origin (SHARE_VIEWER_PATHS), which asks what a share needs, passes its gate and
 *   fetches ciphertext. */

// Ids a URL path carries as themselves: the share's (minted by the sandbox, 16 random bytes in base64url) and a blob's.
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
export const ShareIdSchema = z.string().regex(ID).min(16);
export const ShareBlobIdSchema = z.string().regex(ID);
const Base64UrlSchema = z.string().regex(/^[A-Za-z0-9_-]+$/u);
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const MomentSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);
const EmailSchema = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254));

// Defaults the platform may lower or raise per account; the list answer carries what holds for this one.
export const SHARE_FILE_MAX_BYTES = 100 * 2 ** 20;
export const SHARE_MAX_BYTES = 250 * 2 ** 20;
export const SHARE_ACCOUNT_MAX_BYTES = 2 * 2 ** 30;
export const SHARE_FILES_MAX = 2000;
export const SHARE_INVITEES_MAX = 50;
// What a share's "email me when it's opened" label may run to: the one thing about its content the platform is told.
export const SHARE_NOTIFY_LABEL_MAX = 120;

// Who may open a share, as the platform enforces it.
// - link: anyone holding the link.
// - password: the link and a password. The platform keeps the password salt, which it hands any visitor, and the SHA-256
//   of the password check (isharePasswordCheck), against which it compares what a visitor presents, rate-limited.
// - invite: the link and a sign-in as one of the addresses (Google, or a code mailed to the address).
export const ShareAccessSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link") }),
    z.object({ kind: z.literal("password"), salt: Base64UrlSchema, checkDigest: Sha256HexSchema }),
    z.object({ kind: z.literal("invite"), emails: z.array(EmailSchema).min(1).max(SHARE_INVITEES_MAX) }),
]);
export type ShareAccess = z.infer<typeof ShareAccessSchema>;

// The same, as the sandbox reads it back: never the password's salt or digest.
export const ShareAccessSummarySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link") }),
    z.object({ kind: z.literal("password") }),
    z.object({ kind: z.literal("invite"), emails: z.array(z.string()) }),
]);
export type ShareAccessSummary = z.infer<typeof ShareAccessSummarySchema>;

/* The sandbox's routes. */

// POST /sandbox/shares: a new share, not yet viewable until its first commit. The id is the sandbox's, since every key
// is bound to it; a taken id is refused 409.
export const ShareCreateBodySchema = z.object({
    id: ShareIdSchema,
    access: ShareAccessSchema,
    // When it stops opening; null for never.
    expiresAt: MomentSchema.nullable(),
    // Present only while its owner wants an email when it is opened: the name that email gives it.
    notifyLabel: z.string().trim().min(1).max(SHARE_NOTIFY_LABEL_MAX).nullable(),
});
export type ShareCreateBody = z.infer<typeof ShareCreateBodySchema>;
export const ShareCreatedSchema = z.object({
    id: ShareIdSchema,
    // The origin links are made on: `<origin>/s/<id>#<secret>`.
    origin: z.url(),
});
export type ShareCreated = z.infer<typeof ShareCreatedSchema>;

// POST /sandbox/shares/{id}/blobs/{blobId}: one blob's bytes as the body. A blob is written once; the same id again is
// refused 409, so a version never changes under a viewer.

// POST /sandbox/shares/{id}/commit: makes a set of uploaded blobs the share's content. Blobs of the version before that
// this one does not name are deleted. `access` re-keys the share along with it: a password set, changed or dropped
// changes every blob's key, so it can only arrive with the blobs sealed under the new one.
export const ShareCommitBodySchema = z.object({
    version: z.number().int().positive(),
    manifest: ShareBlobIdSchema,
    blobs: z.array(ShareBlobIdSchema).max(SHARE_FILES_MAX + 1),
    access: ShareAccessSchema.optional(),
});
export type ShareCommitBody = z.infer<typeof ShareCommitBodySchema>;

// POST /sandbox/shares/{id}/settings: what changes without new blobs. Moving into, out of or within password access
// is refused 409: it changes the key, so it goes through a commit.
export const ShareSettingsBodySchema = z.object({
    access: ShareAccessSchema.optional(),
    expiresAt: MomentSchema.nullable().optional(),
    notifyLabel: z.string().trim().min(1).max(SHARE_NOTIFY_LABEL_MAX).nullable().optional(),
});
export type ShareSettingsBody = z.infer<typeof ShareSettingsBodySchema>;

// POST /sandbox/shares/{id}/remove: deletes every blob; the link answers that its owner took it down.

// What the platform says of one share.
// - draft: created, never committed; opens nothing.
// - live: opens.
// - expired: past expiresAt; its blobs are deleted.
// - removed: its owner took it down.
// - held: taken down after a report, until the platform's people look; says so to the sandbox, never why to a visitor.
export const ShareStateSchema = z.enum(["draft", "live", "expired", "removed", "held"]);
export type ShareState = z.infer<typeof ShareStateSchema>;

// One person who opened an invite share, by the address they signed in with.
export const ShareViewerSchema = z.object({ email: z.string(), views: z.number().int().nonnegative(), firstAt: MomentSchema, lastAt: MomentSchema });
export type ShareViewer = z.infer<typeof ShareViewerSchema>;

export const ShareStatusSchema = z.object({
    id: ShareIdSchema,
    state: ShareStateSchema,
    createdAt: MomentSchema,
    updatedAt: MomentSchema,
    // 0 until the first commit.
    version: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    expiresAt: MomentSchema.nullable(),
    access: ShareAccessSummarySchema,
    notifyLabel: z.string().nullable(),
    // Opens counted when a visitor fetched the manifest, at most one per visitor an hour.
    views: z.number().int().nonnegative(),
    lastViewedAt: MomentSchema.nullable(),
    // Invite shares only.
    viewers: z.array(ShareViewerSchema),
});
export type ShareStatus = z.infer<typeof ShareStatusSchema>;

export const ShareLimitsSchema = z.object({
    fileMaxBytes: z.number().int().positive(),
    shareMaxBytes: z.number().int().positive(),
    accountMaxBytes: z.number().int().positive(),
    // What this account's shares hold now, every sandbox of it together.
    usedBytes: z.number().int().nonnegative(),
});
export type ShareLimits = z.infer<typeof ShareLimitsSchema>;

// POST /sandbox/shares/list: this sandbox's shares, or the ones named.
export const ShareListBodySchema = z.object({ ids: z.array(ShareIdSchema).max(500).optional() });
export type ShareListBody = z.infer<typeof ShareListBodySchema>;
export const ShareListAnswerSchema = z.object({ origin: z.url(), limits: ShareLimitsSchema, shares: z.array(ShareStatusSchema) });
export type ShareListAnswer = z.infer<typeof ShareListAnswerSchema>;

/* The viewer's routes, on the share origin, for anyone holding a link. */

export const SHARE_VIEWER_PATHS = {
    // GET: what the share needs before its manifest can be fetched.
    status: "/v1/shares/{id}",
    // POST ShareUnlockBody: a password share's check, for a pass.
    unlock: "/v1/shares/{id}/unlock",
    // POST ShareEmailCodeBody: mail a sign-in code, if the address is invited; answered the same either way.
    emailCode: "/v1/shares/{id}/email-code",
    // POST ShareEmailVerifyBody: the code, for a pass.
    emailVerify: "/v1/shares/{id}/email-verify",
    // POST ShareGoogleBody: a Google ID token, for a pass.
    google: "/v1/shares/{id}/google",
    // GET: a blob's ciphertext, Range honoured; `authorization: Bearer <pass>` where the share has a gate.
    blob: "/v1/shares/{id}/blobs/{blobId}",
    // POST ShareReportBody.
    report: "/v1/shares/{id}/report",
    // GET: the viewer's page for a link.
    page: "/s/{id}",
} as const;

// A viewer path with its {params} filled.
export const shareViewerPath = (path: string, params: Readonly<Record<string, string>>): string =>
    path.replace(/\{(\w+)\}/gu, (_, name: string) => encodeURIComponent(params[name] ?? ""));

// What stands between a visitor and the manifest.
export const ShareGateSchema = z.enum(["none", "password", "sign-in"]);
export type ShareGate = z.infer<typeof ShareGateSchema>;

export const ShareViewerStatusSchema = z.discriminatedUnion("state", [
    z.object({
        state: z.literal("live"),
        id: ShareIdSchema,
        suite: z.literal("ishare/1"),
        version: z.number().int().positive(),
        gate: ShareGateSchema,
        // The manifest's blob id, present only with no gate; a gated share hands it with the pass.
        manifest: ShareBlobIdSchema.nullable(),
        // A password share's scrypt salt.
        passwordSalt: Base64UrlSchema.nullable(),
        // How an invited visitor may sign in: always by a mailed code, by Google where the share origin has a client id.
        googleClientId: z.string().nullable(),
        // Who shared it, as the platform knows the account: never what the content claims.
        sender: z.object({ name: z.string(), email: z.string().nullable() }),
        // Whether a report has anyone to go to: false on a copy a sandbox keeps itself, absent where the platform keeps it.
        reports: z.boolean().optional(),
        updatedAt: MomentSchema,
        expiresAt: MomentSchema.nullable(),
    }),
    // One answer for every share that does not open, saying only which of these it is.
    z.object({ state: z.enum(["expired", "removed", "held", "unknown"]) }),
]);
export type ShareViewerStatus = z.infer<typeof ShareViewerStatusSchema>;

export const ShareUnlockBodySchema = z.object({ check: Base64UrlSchema });
export const ShareEmailCodeBodySchema = z.object({ email: EmailSchema });
export const ShareEmailVerifyBodySchema = z.object({ email: EmailSchema, code: z.string().trim().regex(/^\d{6}$/u) });
export const ShareGoogleBodySchema = z.object({ credential: z.string().min(1).max(8192) });

// A pass: what a gated share's blobs are fetched with, for this share alone, until it expires.
export const SharePassSchema = z.object({ pass: z.string(), manifest: ShareBlobIdSchema, expiresAt: MomentSchema });
export type SharePass = z.infer<typeof SharePassSchema>;

// What a visitor reports. The secret is theirs to include: without it the platform's people cannot see what they are
// asked to judge, since the platform holds only ciphertext.
export const ShareReportReasonSchema = z.enum(["phishing", "malware", "illegal", "abuse", "copyright", "other"]);
export const ShareReportBodySchema = z.object({
    reason: ShareReportReasonSchema,
    details: z.string().trim().max(2000).optional(),
    secret: Base64UrlSchema.optional(),
    email: EmailSchema.optional(),
});
export type ShareReportBody = z.infer<typeof ShareReportBodySchema>;

// Every refusal on the viewer's routes: a code the page words, never a server's sentence.
export const ShareViewerErrorSchema = z.object({
    error: z.enum(["not-found", "gone", "wrong-password", "too-many-attempts", "not-invited", "wrong-code", "pass-required", "bad-request"]),
    // Seconds until another attempt is taken, with too-many-attempts.
    retryAfter: z.number().int().positive().optional(),
});
export type ShareViewerError = z.infer<typeof ShareViewerErrorSchema>;
