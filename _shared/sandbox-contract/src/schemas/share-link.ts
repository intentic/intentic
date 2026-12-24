// share-link: a file, folder or conversation shared as a link, its copy encrypted
import { z } from "zod";
import { ShareDetailSchema, ShareTurnsSchema } from "./share.js";

// A shared link is an encrypted copy (ishare/1, protocol/crypto/ishare.ts), kept by the platform or by the sandbox itself.
// The link carries the key in its fragment, so whoever keeps the copy stores what it cannot read; the sandbox keeps the
// link, and with it the only way to open the copy, in its own state.

// Who keeps the copy. - platform: the link opens while this sandbox is off, and can ask for a sign-in and email its owner.
// - sandbox: served from this sandbox's own public address, so it opens while the sandbox runs; a password, an expiry
// and a view count hold there too, a sign-in and an email do not, since both take the platform.
export const ShareLinkKeeperSchema = z.enum(["platform", "sandbox"]);
export type ShareLinkKeeper = z.infer<typeof ShareLinkKeeperSchema>;

// What was shared. A path is workspace-relative, the agent's records (`.intentic/records/artifacts/...`) included.
export const ShareLinkSourceSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("file"), path: z.string().min(1).describe("The file, relative to the workspace root.") }),
    z.object({
        kind: z.literal("folder"),
        path: z.string().min(1).describe("The folder, relative to the workspace root. Shared whole, as a small site when it holds an index.html."),
    }),
    z.object({
        kind: z.literal("conversation"),
        conversationId: z.string().min(1).describe("Which conversation."),
        detail: ShareDetailSchema.describe("The two speakers' words alone, or the agent's work and thinking too."),
        turns: ShareTurnsSchema.optional(),
    }),
]);
export type ShareLinkSource = z.infer<typeof ShareLinkSourceSchema>;

// Who may open it, as asked for. A password is never stored: it only derives the key.
export const ShareLinkAccessInputSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link") }),
    z.object({
        kind: z.literal("password"),
        password: z.string().min(4).max(200).describe("Asked of everyone who opens the link. Never stored: the copy's key is made from it."),
    }),
    z.object({
        kind: z.literal("invite"),
        emails: z.array(z.email()).min(1).max(50).describe("Who may open it, each signing in with Google or a code mailed to the address."),
    }),
]);
export type ShareLinkAccessInput = z.infer<typeof ShareLinkAccessInputSchema>;

// Who may open it, as listed: the password itself is never read back.
export const ShareLinkAccessSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link") }),
    z.object({ kind: z.literal("password") }),
    z.object({ kind: z.literal("invite"), emails: z.array(z.string()).describe("The invited addresses.") }),
]);
export type ShareLinkAccess = z.infer<typeof ShareLinkAccessSchema>;

export const ShareLinkExpirySchema = z.enum(["7d", "30d", "90d", "never"]).describe("How long the link opens, counted from now.");
export type ShareLinkExpiry = z.infer<typeof ShareLinkExpirySchema>;

// - live: opens. - expired: past its date; the copy is gone. - removed: taken down. - held: taken down after a report,
// until the platform's people have looked. - pending: the copy is still being made or uploaded. - failed: the last upload
// did not finish; `error` says why, and Update tries again.
export const ShareLinkStateSchema = z.enum(["pending", "live", "expired", "removed", "held", "failed"]);
export type ShareLinkState = z.infer<typeof ShareLinkStateSchema>;

export const ShareLinkViewerSchema = z.object({
    email: z.string().describe("The address they signed in with."),
    views: z.number().describe("How many times they opened it."),
    lastAt: z.number().describe("When they last opened it, in milliseconds."),
});

export const ShareLinkSchema = z.object({
    id: z.string().describe("The share's id: the path of its link, minted at random by this sandbox."),
    title: z.string().describe("What the page is headed with, and what this sandbox calls it."),
    source: ShareLinkSourceSchema,
    keptBy: ShareLinkKeeperSchema.optional().describe("Who keeps the copy: `sandbox` for one this sandbox serves itself, open only while it runs. Absent means the platform."),
    access: ShareLinkAccessSchema,
    url: z.string().describe("The whole link, key included. Anyone holding it can open a link share, so it is shown only to the sandbox's people."),
    state: ShareLinkStateSchema,
    error: z.string().optional().describe("Why the last upload failed, in words."),
    createdAt: z.number().describe("When it was first shared, in milliseconds."),
    updatedAt: z.number().describe("When the copy behind the link was last taken, in milliseconds. A link is a snapshot: later edits are not in it until Update."),
    expiresAt: z.number().nullable().describe("When it stops opening, in milliseconds; null for never."),
    notify: z.boolean().describe("Whether its owner is emailed when it is opened, which tells the platform its title."),
    bytes: z.number().describe("The size of the copy as stored."),
    files: z.number().describe("How many files the copy holds."),
    views: z.number().describe("How many times it was opened, at most once per visitor an hour."),
    lastViewedAt: z.number().nullable().describe("When it was last opened, in milliseconds."),
    viewers: z.array(ShareLinkViewerSchema).describe("For an invite share, who opened it."),
});
export type ShareLink = z.infer<typeof ShareLinkSchema>;

// Why the platform cannot keep a new link: no platform it is registered with (a sandbox set up without one), a platform that
// keeps no shares, or one it cannot reach now.
export const ShareLinksUnavailableSchema = z.enum(["no-platform", "not-offered", "unreachable"]);
export type ShareLinksUnavailable = z.infer<typeof ShareLinksUnavailableSchema>;

export const ShareLinksListSchema = z.object({
    available: z.boolean().describe("Whether the platform can keep a new link now."),
    unavailable: ShareLinksUnavailableSchema.optional().describe("Why not, when it cannot."),
    keepsHere: z
        .boolean()
        .optional()
        .describe("Whether this sandbox can keep a new link itself: it needs a public address to serve it from. Absent from a sandbox that never keeps one."),
    usage: z
        .object({
            usedBytes: z.number(),
            accountMaxBytes: z.number(),
            fileMaxBytes: z.number(),
            shareMaxBytes: z.number(),
        })
        .optional()
        .describe("What the account's links hold, and its limits, as the platform last said."),
    links: z.array(ShareLinkSchema).describe("Every link this sandbox made that is not removed, newest first."),
});
export type ShareLinksList = z.infer<typeof ShareLinksListSchema>;

export const ShareLinkCreateSchema = z.object({
    source: ShareLinkSourceSchema,
    keptBy: ShareLinkKeeperSchema.optional().describe("Who is to keep the copy. Absent, the platform does where it keeps shared links, and this sandbox where it does not."),
    title: z.string().trim().min(1).max(120).describe("What the page is headed with."),
    access: ShareLinkAccessInputSchema,
    expiry: ShareLinkExpirySchema,
    notify: z.boolean().describe("Email the owner when it is opened; tells the platform the title, which it otherwise never learns."),
});
export type ShareLinkCreate = z.infer<typeof ShareLinkCreateSchema>;

export const ShareLinkUpdateSchema = z.object({ id: z.string().min(1).describe("Which link to re-take from its source. Its address stays the same.") });

export const ShareLinkSettingsSchema = z.object({
    id: z.string().min(1).describe("Which link."),
    title: z.string().trim().min(1).max(120).optional(),
    access: ShareLinkAccessInputSchema.optional().describe("Setting, changing or dropping a password re-seals the copy already shared under a new key; the address stays the same."),
    expiry: ShareLinkExpirySchema.optional(),
    notify: z.boolean().optional(),
});
export type ShareLinkSettings = z.infer<typeof ShareLinkSettingsSchema>;

export const ShareLinkRemoveSchema = z.object({ id: z.string().min(1).describe("Which link to take down. Its copy is deleted.") });

/* The manifest: the first blob a viewer opens, sealed like the files (ishare/1), so the platform never sees a name. */

// A path inside the share: forward slashes, no empty, `.` or `..` segment.
const SharePathSchema = z
    .string()
    .min(1)
    .max(1024)
    .refine((path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "a relative path with no . or .. segments");

export const ShareManifestFileSchema = z.object({
    path: SharePathSchema,
    type: z.string().max(200).describe("Its media type, which the viewer renders it by."),
    size: z.number().int().nonnegative().describe("Its plaintext size, which says how many chunks its blob holds."),
    blob: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u).describe("The blob it is sealed in."),
});
export type ShareManifestFile = z.infer<typeof ShareManifestFileSchema>;

export const ShareManifestSchema = z.object({
    suite: z.literal("ishare/1"),
    version: z.number().int().positive(),
    kind: z.enum(["file", "folder", "conversation"]),
    title: z.string().max(200),
    createdAt: z.number(),
    updatedAt: z.number(),
    // What the viewer opens first: the file itself, a folder's index.html or first file, a conversation's
    // `conversation.json` (a SharePayload, events/transcript.ts, its pictures beside it under `files/`).
    entry: SharePathSchema,
    // The content key every file of this version is sealed under, base64url: the manifest alone is sealed under the
    // link's master, so a new password re-seals it without touching a file.
    key: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    files: z.array(ShareManifestFileSchema).max(2000),
});
export type ShareManifest = z.infer<typeof ShareManifestSchema>;

// Where a conversation's payload sits in its manifest.
export const SHARE_CONVERSATION_ENTRY = "conversation.json";
