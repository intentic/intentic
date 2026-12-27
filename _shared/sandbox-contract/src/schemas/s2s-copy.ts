import { z } from "zod";
import { S2sBase64UrlSchema, S2sPublicKeysV2Schema } from "./s2s-identity.js";
import { S2sSessionOpenV2Schema } from "./s2s-wire.js";
import { CopyItemSchema } from "./sandbox-copies.js";

// COPYING BETWEEN TWO SANDBOXES OF ONE OWNER, the wire between the two daemons (schemas/sandbox-copies.ts is what the
// editor sees). The sandbox copied to asks, the one copied from answers; nothing is ever pushed.
//
//   POST /s2s/copy/session   opens a session over an offer's ticket, signed by the one key the offer names
//   POST /s2s/copy/ask       one ask (S2sCopyAskSchema), sealed under the session's key
//   POST /s2s/copy/bytes     the `bytes` ask alone, on the bulk lane
//
// Both answer 200 with a stream sealed frame by frame (the daemon's copies/engine/wire/sealed-stream.ts): JSON lines, or
// for `bytes` the files' contents. A stream that ends without its last frame was cut short, whatever it said so far.
// Every field added here is optional: the two sandboxes update on days of their own.

// POST /s2s/copy/session. The ticket only names the offer: a session is opened to the key pinned in it and to no other.
export const S2sCopySessionOpenSchema = z.object({
    ticket: z.string().min(1).max(200),
    keys: S2sPublicKeysV2Schema.describe("The asker's public keys, whose fingerprint the offer names and the session request is signed under."),
    open: S2sSessionOpenV2Schema,
});
export type S2sCopySessionOpen = z.infer<typeof S2sCopySessionOpenSchema>;

// The body of an ask: AES-256-GCM under the session's key, bound to the session, the route, the time and the nonce.
export const S2sCopySealedSchema = z.object({
    at: z.number().int().nonnegative(),
    nonce: S2sBase64UrlSchema,
    // An ask names files by number, so a few hundred kilobytes is a large one.
    body: S2sBase64UrlSchema.max(4_000_000),
});
export type S2sCopySealed = z.infer<typeof S2sCopySealedSchema>;

const itemId = CopyItemSchema.shape.id;
const job = z.string().min(1).max(100);
const pack = z.string().min(1).max(100);

// One file of a packed tree by its number in the tree's index; a part of a large one from an offset, for so many bytes.
export const S2sCopyWantSchema = z.union([
    z.tuple([z.number().int().nonnegative()]),
    z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().positive()]),
]);
export type S2sCopyWant = z.infer<typeof S2sCopyWantSchema>;

export const S2sCopyAskSchema = z.discriminatedUnion("ask", [
    // Everything here, at once.
    z.object({ ask: z.literal("list") }),
    // Sizes and fingerprints of the items that take a walk to know, each as it is known.
    z.object({ ask: z.literal("measure"), ids: z.array(itemId).max(5000) }),
    z.object({ ask: z.literal("children"), id: itemId }),
    // A copy starts: from here on it may read exactly these items, after the offer ended too, until `end`.
    z.object({
        ask: z.literal("begin"),
        job,
        credentials: z.boolean(),
        // `of`: the expandable item it was found inside.
        items: z.array(z.object({ id: itemId, of: itemId.optional() })).max(5000),
    }),
    z.object({ ask: z.literal("pack"), job, id: itemId }),
    z.object({ ask: z.literal("bytes"), pack, tree: z.number().int().nonnegative(), want: z.array(S2sCopyWantSchema).max(20_000) }),
    // Everything of a packed item was read.
    z.object({ ask: z.literal("release"), pack }),
    // The copy ended: nothing more is read under it.
    z.object({ ask: z.literal("end"), job }),
]);
export type S2sCopyAsk = z.infer<typeof S2sCopyAskSchema>;

// The first line of `list`.
export const S2sCopySourceSchema = z.object({
    name: z.string().max(200),
    sandboxId: z.string().max(100).optional(),
    // What fingerprints are keyed with under this offer, on both sides.
    salt: S2sBase64UrlSchema,
    credentials: z.boolean(),
    until: z.number().int().nonnegative(),
});
export type S2sCopySource = z.infer<typeof S2sCopySourceSchema>;

// One item as the source lists it. `kind` is any word: an asker older than the source leaves out what it does not know.
export const S2sCopyListedSchema = CopyItemSchema.pick({
    id: true,
    label: true,
    detail: true,
    mark: true,
    bytes: true,
    changedAt: true,
    credentials: true,
    buildSteps: true,
}).extend({
    kind: z.string().max(100),
    signInAgain: z.boolean().optional(),
    expandable: z.boolean().optional(),
    fingerprint: z.string().max(200).optional(),
    parts: z.array(z.string().max(200)).max(200_000).optional(),
    blocked: z.string().max(300).optional(),
    recommended: z.boolean().optional(),
    // It holds credentials and can still come without them.
    withoutCredentials: z.boolean().optional(),
});
export type S2sCopyListed = z.infer<typeof S2sCopyListedSchema>;

// One line of `measure`: what is known of an item now.
export const S2sCopyMeasuredSchema = S2sCopyListedSchema.pick({ id: true, bytes: true, changedAt: true, fingerprint: true, parts: true });
export type S2sCopyMeasured = z.infer<typeof S2sCopyMeasuredSchema>;

// The first line of `pack`: what the item's kind says to itself at the other end, and the trees that go with it.
export const S2sCopyPackedSchema = z.object({
    pack,
    document: z.unknown(),
    trees: z.array(z.object({ name: z.string().min(1).max(100), onto: z.enum(["workspace", "history"]) })).max(100),
});
export type S2sCopyPacked = z.infer<typeof S2sCopyPackedSchema>;

// One thing in a tree, by its path below the tree (empty: the tree is this one file), forward slashes. `d` a folder,
// `f` a file with its size and its time in whole milliseconds, `l` a link with where it points.
export const S2sCopyEntrySchema = z.union([
    z.tuple([z.literal("d"), z.string(), z.number().int()]),
    z.tuple([z.literal("f"), z.string(), z.number().int(), z.number().int().nonnegative(), z.number().int()]),
    z.tuple([z.literal("l"), z.string(), z.string()]),
]);
export type S2sCopyEntry = z.infer<typeof S2sCopyEntrySchema>;

// The lines of `pack` after the first: a tree's index in order, a folder before what is in it. A file's number, by which
// `bytes` asks for it, is its place in that order.
export const S2sCopyIndexSchema = z.object({ tree: z.number().int().nonnegative(), entries: z.array(S2sCopyEntrySchema) });

// A line that ends an answer without the rest: `refused` stays so, `gone` is asked for again from the start (a pack or a
// session this sandbox no longer holds), `failed` is this item's own trouble.
export const S2sCopyErrorSchema = z.object({ error: z.string().max(500), code: z.enum(["refused", "gone", "failed"]) });
export type S2sCopyError = z.infer<typeof S2sCopyErrorSchema>;
