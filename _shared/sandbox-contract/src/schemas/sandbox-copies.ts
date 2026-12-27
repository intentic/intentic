import { z } from "zod";
import { AppKeySchema, AppMarkSchema } from "./native-apps.js";

// COPYING FROM ANOTHER SANDBOX (2026-12-27): making this sandbox more like another of its owner's, all of it or one thing.
// The owner, on Intentic OS: a PC comes with a sandbox of its own, and what they have elsewhere (apps with their sign-ins,
// files, connections, how agents work there) is brought to it, whole or in part, now or any time later. From then on the
// two diverge; nothing here keeps them in step.
//
// THREE CALLS, SO NEITHER SANDBOX EVER HOLDS A STANDING KEY TO THE OTHER. The owner is signed in to both in the editor,
// which carries two sealed words between them:
//   1. `request` on the sandbox copied TO: who it is (its s2s identity), as one opaque string.
//   2. `offer` on the sandbox copied FROM, by its owner: lets exactly that sandbox read what it has, for a while, and
//      says whether its credentials may go. One opaque string again.
//   3. `plan` back on the first: it reads the inventory over an s2s session and compares it with what it has.
// Then `start` runs a job in the daemon, which goes on with every window closed. The bytes go from sandbox to sandbox,
// sealed to the receiving one, never through a browser.
//
// EVERYTHING IS AN ITEM of a kind, and a kind is one adapter in the daemon (copies/kinds/) that knows how to list, pack,
// compare and put in place what it owns. A new thing worth copying is a new kind, never a second mechanism.

export const CopyItemKindSchema = z.enum([
    // A program with a window: installed here as its own source installs it, then its settings, data and sign-ins.
    "app",
    // One browser profile with its sign-ins: an account agents act as, or the owner's own.
    "browser",
    // A model provider's account.
    "ai-account",
    // A card of the Connections page with its credential.
    "connection",
    "secret",
    // One repository: its working tree and its git history.
    "repo",
    // One folder or file of the workspace that is not in a repository.
    "files",
    // The workspace's standing instructions (AGENTS.md).
    "instructions",
    "skill",
    "role",
    // Arrive switched off, as from anywhere: two sandboxes must not both send the morning mail.
    "automation",
    "workflow",
    "extension",
    // The agent settings that differ from their defaults.
    "settings",
    // What was added to the image: one item, the steps the other sandbox's owner approved.
    "environment",
    // Every conversation with its transcript.
    "conversations",
]);
export type CopyItemKind = z.infer<typeof CopyItemKindSchema>;

export const CopyItemStateSchema = z.enum([
    // Not here yet.
    "new",
    // Here, and the same.
    "same",
    // Here, and different: copying replaces what is here, which can be undone.
    "changed",
    // Cannot be copied; `reason` says why.
    "blocked",
]);
export type CopyItemState = z.infer<typeof CopyItemStateSchema>;

const bytes = z.number().int().nonnegative();
// Epoch milliseconds, as every time in this file.
const moment = z.number().int().nonnegative();

export const CopyItemSchema = z.object({
    // `<kind>:<its name in that kind>`, the same every time it is listed: `app:discord`, `files:notes/2026`.
    id: z.string().min(1).max(500),
    kind: CopyItemKindSchema,
    label: z.string().min(1).max(200),
    // What tells two of a kind apart, in a few words: an address, a folder's place, a provider.
    detail: z.string().max(300).optional(),
    // How an app is drawn, as the Apps view draws it, and a brand or a site by the same shape.
    mark: AppMarkSchema.optional(),
    // What would travel. Absent while it is still being measured (`CopyPlan.measuring`).
    bytes: bytes.optional(),
    changedAt: moment.optional(),
    // It holds sign-ins or keys, so it goes only when both ends allow credentials.
    credentials: z.boolean(),
    state: CopyItemStateSchema,
    reason: z.string().max(300).optional(),
    // What is here under the same name, when `changed`.
    here: z.object({ bytes: bytes.optional(), changedAt: moment.optional() }).optional(),
    // Whether "Everything" takes it. A `changed` item never is: replacing is picked by hand.
    recommended: z.boolean(),
    // It arrives and still has to be signed in here, because its provider allows a sign-in only in one place at a time.
    signInAgain: z.boolean().default(false),
    // It has parts of its own to pick from (`children`): a folder.
    expandable: z.boolean().default(false),
    // It brings steps of its own to this sandbox's image, which the page says beside Copy: that press is the yes to them.
    buildSteps: z.boolean().optional(),
});
export type CopyItem = z.infer<typeof CopyItemSchema>;

export const CopySourceSchema = z.object({
    // The sandbox's id on the platform, which the editor draws its name and logo by.
    sandboxId: z.string().min(1).max(100).optional(),
    name: z.string().min(1).max(200),
});
export type CopySource = z.infer<typeof CopySourceSchema>;

export const CopyPlanSchema = z.object({
    // Names this plan for `children` and `start`; reading another replaces it.
    token: z.string().min(1).max(200),
    from: CopySourceSchema,
    items: z.array(CopyItemSchema),
    // Sizes are still coming in; the state is pushed as they do.
    measuring: z.boolean(),
    // Whether the other side lets credentials go with this offer.
    credentials: z.boolean(),
    // Room on this sandbox's disk.
    freeBytes: bytes.optional(),
    readAt: moment,
    // The offer behind it ends then; a job started before goes on.
    expiresAt: moment,
});
export type CopyPlan = z.infer<typeof CopyPlanSchema>;

export const CopyItemPhaseSchema = z.enum([
    "waiting",
    "copying",
    // Everything is here and is being put in place: an app installing, a profile opening.
    "setting-up",
    "done",
    "failed",
    "cancelled",
    // Copied, then put back as it was before.
    "undone",
]);
export type CopyItemPhase = z.infer<typeof CopyItemPhaseSchema>;

// The one thing left for a person once an item is in.
export const CopyNextSchema = z.object({
    kind: z.enum(["sign-in", "rebuild", "turn-on", "add-credential"]),
    note: z.string().max(300).optional(),
});
export type CopyNext = z.infer<typeof CopyNextSchema>;

export const CopyJobItemSchema = z.object({
    id: CopyItemSchema.shape.id,
    kind: CopyItemKindSchema,
    label: CopyItemSchema.shape.label,
    mark: AppMarkSchema.optional(),
    phase: CopyItemPhaseSchema,
    progress: z.object({ done: bytes, total: bytes.optional() }).optional(),
    // What it is doing now, when the phase alone does not say: "Installing Discord".
    detail: z.string().max(200).optional(),
    error: z.string().max(500).optional(),
    next: CopyNextSchema.optional(),
    // What it replaced is still kept, so it can be put back.
    undoable: z.boolean().default(false),
    // The installed app it made, to open it by.
    app: AppKeySchema.optional(),
});
export type CopyJobItem = z.infer<typeof CopyJobItemSchema>;

export const CopyJobSchema = z.object({
    id: z.string().min(1).max(200),
    from: CopySourceSchema,
    // `paused`: the other sandbox does not answer (asleep, offline); it goes on by itself when it does.
    phase: z.enum(["running", "paused", "done", "cancelled"]),
    note: z.string().max(300).optional(),
    items: z.array(CopyJobItemSchema),
    progress: z.object({ done: bytes, total: bytes.optional() }),
    startedAt: moment,
    updatedAt: moment,
    endedAt: moment.optional(),
});
export type CopyJob = z.infer<typeof CopyJobSchema>;

// A sandbox that may copy from this one now, for the one quiet line that says so and stops it (`POST /copies/revoke`).
export const CopyGrantSchema = z.object({
    id: z.string().min(1).max(200),
    to: CopySourceSchema,
    // Whether sign-ins, keys and secret values go with it.
    credentials: z.boolean(),
    // When it ends by itself: an hour after it was offered, or a week after a copy it started, which ends it when done.
    until: moment,
    // A copy started under it is still under way.
    copying: z.boolean(),
});
export type CopyGrant = z.infer<typeof CopyGrantSchema>;

// GET /copies: what the page draws, in one read; pushed through the `copies` runtime domain as it moves.
export const CopiesStateSchema = z.object({
    plan: CopyPlanSchema.optional(),
    // The newest first: the one under way, and the last few that ended until they are put away.
    jobs: z.array(CopyJobSchema),
    // Who may copy from here now; absent from a daemon that does not say.
    offers: z.array(CopyGrantSchema).optional(),
});
export type CopiesState = z.infer<typeof CopiesStateSchema>;

const Word = z.string().min(1).max(20_000);
export const CopyRequestSchema = z.object({ request: Word });
export type CopyRequest = z.infer<typeof CopyRequestSchema>;

export const CopyOfferInputSchema = z.object({
    request: Word.describe("What the receiving sandbox answered to `POST /copies/request`."),
    credentials: z.boolean().describe("Whether sign-ins, keys and secret values may go with what is copied."),
});
export const CopyOfferSchema = z.object({ offer: Word, expiresAt: moment });
export type CopyOffer = z.infer<typeof CopyOfferSchema>;

export const CopyPlanInputSchema = z.object({
    offer: Word.describe("What the sandbox copied from answered to `POST /copies/offer`."),
    // A sandbox does not always know its own row yet; whoever asked it for the offer does.
    from: CopySourceSchema.optional().describe("What the person's own list calls that sandbox, kept with the plan and its copies."),
});

export const CopyChildrenInputSchema = z.object({ token: CopyPlanSchema.shape.token, id: CopyItemSchema.shape.id });
export const CopyChildrenSchema = z.object({ items: z.array(CopyItemSchema) });

export const CopyStartInputSchema = z.object({
    token: CopyPlanSchema.shape.token,
    // Items of the plan or of its `children`. One that is `changed` is replaced; naming it is the yes to that.
    items: z.array(CopyItemSchema.shape.id).min(1).max(5000),
    credentials: z.boolean().describe("Take the credentials the items hold. Without it such an item arrives without them, or not at all."),
});
export type CopyStartInput = z.input<typeof CopyStartInputSchema>;

export const CopyJobInputSchema = z.object({ job: CopyJobSchema.shape.id });
// No items named: every one that failed (`retry`), every one that can be (`undo`).
export const CopyJobItemsInputSchema = CopyJobInputSchema.extend({ items: z.array(CopyItemSchema.shape.id).max(5000).optional() });

export const CopyRevokeInputSchema = z.object({ offer: CopyGrantSchema.shape.id });
