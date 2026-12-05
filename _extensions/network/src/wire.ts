import { z } from "zod";
import { BridgeItemSchema, RecordTypeSchema } from "./server/records.js";

// `intentic` follows another sandbox's intentic-network/1 log (peers/), `intentic2` an author's intentic-network/2 log
// (node/follow/).
export const SourceKindSchema = z.enum(["rss", "bluesky", "nostr", "atlas", "intentic", "intentic2"]);
export const AddSourceSchema = z.object({ kind: SourceKindSchema, address: z.string().trim().min(1).max(4096), label: z.string().trim().max(200).default(""), schemaType: RecordTypeSchema.default("Article") });
// `icon` is the source's face (a feed's channel image, a Bluesky account's avatar, a Nostr profile's picture), as the
// poller last saw it, so the feed's index shows the face its cards do.
export const SourceSchema = AddSourceSchema.extend({ id: z.string(), enabled: z.boolean(), createdAt: z.number(), lastPollAt: z.number().nullable(), nextPollAt: z.number(), failures: z.number(), lastError: z.string().nullable(), etag: z.string().nullable(), lastModified: z.string().nullable(), icon: z.string().nullable() });
export type Source = z.infer<typeof SourceSchema>;
// An envelope as this store holds it (server/records.ts): the bridge's record, proof and original, with where and when it
// was read and the curator's judgement. `original` is left out of feed pages and sent by `GET /items/<id>` alone.
export const ItemSchema = BridgeItemSchema.extend({ id: z.string(), sourceId: z.string(), fetchedAt: z.number(), publishedAt: z.number().nullable(), score: z.number().nullable(), summary: z.string().nullable(), labels: z.array(z.string()), curatedAt: z.number().nullable() });
export type Item = z.infer<typeof ItemSchema>;
// THE FEED'S ONE READ: an order, one scope (everything, a kind, the signed ones, one source or one topic), an optional
// text search, and a cursor from the page before. Posts are SocialMediaPosting and Comment; articles Article and
// BlogPosting; CreativeWork shows only under everything.
export const FeedOrderSchema = z.enum(["top", "latest"]);
export type FeedOrder = z.infer<typeof FeedOrderSchema>;
export const FeedScopeSchema = z.union([
    z.enum(["all", "posts", "articles", "signed"]),
    z.string().regex(/^source:.{1,100}$/u),
    z.string().regex(/^topic:.{1,60}$/u),
]);
export type FeedScope = z.infer<typeof FeedScopeSchema>;
export const FeedQuerySchema = z.object({
    order: FeedOrderSchema.default("top"),
    scope: FeedScopeSchema.default("all"),
    q: z.string().trim().max(500).optional(),
    // Opaque: the last page's `next`, never built by a caller.
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(60).default(30),
});
export type FeedQuery = z.infer<typeof FeedQuerySchema>;
export const FeedPageSchema = z.object({ items: z.array(ItemSchema), next: z.string().nullable() });
export type FeedPage = z.infer<typeof FeedPageSchema>;
// How many items each scope of the feed's index holds now.
export const FeedCountsSchema = z.object({
    all: z.number().int().min(0),
    posts: z.number().int().min(0),
    articles: z.number().int().min(0),
    signed: z.number().int().min(0),
    sources: z.record(z.string(), z.number().int().min(0)),
    // The curator's labels, most used first, at most twenty.
    topics: z.array(z.object({ label: z.string(), count: z.number().int().min(0) })).max(20),
});
export type FeedCounts = z.infer<typeof FeedCountsSchema>;
export const SearchSchema = z.object({ query: z.string().max(500).optional(), type: RecordTypeSchema.optional(), source: z.string().max(100).optional(), since: z.iso.datetime().optional(), limit: z.number().int().min(1).max(100).default(30), uncurated: z.boolean().optional() });
export type Search = z.infer<typeof SearchSchema>;
export const CurateSchema = z.object({ id: z.string().min(1).max(100), score: z.number().min(0).max(100), summary: z.string().max(2000), labels: z.array(z.string().trim().min(1).max(60)).max(12) });
export const SettingsSchema = z.object({
    curationRules: z.string().max(10000).default("Prefer original, useful sources. Summarize the substance, label the topic, and score relevance from 0 to 100."),
    pollMinutes: z.number().int().min(5).max(1440).default(30),
    retentionDays: z.number().int().min(1).max(3650).default(30),
    maxItems: z.number().int().min(100).max(100000).default(10000),
    nostrRelays: z.string().max(2000).default("wss://relay.damus.io\nwss://nos.lol"),
    // Start a curator run by itself after a poll that brought new items; off, only a press starts one.
    autoCurate: z.boolean().default(false),
    // How many rounds of 50 items one curator run reads at most.
    curateBatches: z.number().int().min(1).max(20).default(4),
    // Whether approving a publication needs a passkey; off, a passkey is offered and a plain yes also publishes.
    requirePasskey: z.boolean().default(false),
    // The author name this sandbox's publications carry; empty, the sandbox's own name.
    authorName: z.string().max(200).default(``),
    // What the catalog says this log is about, comma-separated; and its languages.
    catalogKeywords: z.string().max(1000).default(``),
    catalogLanguages: z.string().max(200).default(``),
    // Other sandboxes this one asks to cosign the checkpoints it reads, and whose catalogs it searches: addresses, one a line.
    witnesses: z.string().max(4000).default(``),
    guides: z.string().max(4000).default(``),
    // Attestation issuers this reader trusts, by key fingerprint (isk2:…, or isk1:… for one still vouching under s2s/1), one
    // a line: their vouches lift a peer to L3.
    trustedIssuers: z.string().max(8000).default(``),
    // What this sandbox does for others: cosign their checkpoints, mirror the logs it follows, answer guide searches.
    witnessMode: z.boolean().default(false),
    mirrorMode: z.boolean().default(false),
    guideMode: z.boolean().default(false),
});
export type Settings = z.infer<typeof SettingsSchema>;
const WaitingSchema = z.object({ id: z.string(), kind: z.enum([`publish`, `withdraw`]), headline: z.string(), createdAt: z.number(), cosign: z.enum([`offered`, `required`]) });
// This sandbox's intentic-network/1 log (server/publisher.ts): read-only now but for withdrawing an entry, and the drafts
// for it still waiting for a yes.
export const V1PublishingSchema = z.object({
    size: z.number().int().min(0),
    // Where anyone reads and verifies it; absent when the daemon names no identity (one from before 2.60.0).
    catalogUrl: z.string().optional(),
    published: z.array(z.object({ seq: z.number(), type: z.string().nullable(), headline: z.string().nullable(), publishedAt: z.string(), tombstoneOf: z.number().nullable(), withdrawn: z.boolean(), cosigned: z.boolean() })),
    waiting: z.array(WaitingSchema),
});
export type V1Publishing = z.infer<typeof V1PublishingSchema>;
// One entry of this sandbox's intentic-network/2 log, as the Published tab lists it (node/node-service.ts `overview`).
export const PublishedEntrySchema = z.object({
    seq: z.number(),
    key: z.string(),
    type: z.string(),
    op: z.enum([`put`, `del`]),
    // What it reads as: a headline, a post's opening, a name; null for an erased or wordless entry.
    headline: z.string().nullable(),
    at: z.string(),
    // A later entry erased it: its words are gone, its leaf stays.
    erased: z.boolean(),
    // It is the record its key holds now; a later put or del at the key makes it history.
    current: z.boolean(),
    // A person approved it with a passkey.
    cosigned: z.boolean(),
});
export type PublishedEntry = z.infer<typeof PublishedEntrySchema>;
// This sandbox's own log, as the Published tab shows it: the intentic-network/2 log it publishes to, what waits for a yes
// (for either log), and the intentic-network/1 log it published to before.
export const PublishingSchema = z.object({
    // How many entries it lists: the log's size less the catalog entries the node writes by itself.
    size: z.number().int().min(0),
    // Where anyone reads and verifies it (its checkpoint door); absent when the daemon names no identity.
    logUrl: z.string().optional(),
    // Newest first; the catalog the node keeps by itself is left out.
    published: z.array(PublishedEntrySchema),
    waiting: z.array(WaitingSchema),
    earlier: V1PublishingSchema.omit({ waiting: true }),
});
export type Publishing = z.infer<typeof PublishingSchema>;
export const PublishRequestSchema = z.object({
    type: z.enum([`SocialMediaPosting`, `Article`, `BlogPosting`]).default(`SocialMediaPosting`),
    headline: z.string().trim().max(300).optional(),
    text: z.string().trim().min(1).max(20_000),
    keywords: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
});
// A followed sandbox or v2 author, as the Peers tab shows it (peers/peer-view.ts).
export const PeerViewSchema = z.object({
    sourceId: z.string(),
    // Which log it follows: a sandbox's intentic-network/1 log, or an author's intentic-network/2 log.
    protocol: z.union([z.literal(1), z.literal(2)]),
    address: z.string(),
    name: z.string(),
    fingerprint: z.string(),
    state: z.enum([`ok`, `held`, `equivocation`]),
    problem: z.string().nullable(),
    domainVerified: z.boolean(),
    passkeyShare: z.number(),
    vouches: z.array(z.object({ issuer: z.string(), trusted: z.boolean(), claims: z.record(z.string(), z.string()) })),
    level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    declared: z.number(),
    verified: z.number(),
    witnessed: z.number(),
    witnesses: z.number(),
    hasEvidence: z.boolean(),
    syncedAt: z.number().nullable(),
});
export type PeerView = z.infer<typeof PeerViewSchema>;
export const DiscoverHitSchema = z.object({ address: z.string(), name: z.string(), types: z.array(z.string()), keywords: z.array(z.string()), languages: z.array(z.string()), via: z.string() });
export type DiscoverHitView = z.infer<typeof DiscoverHitSchema>;
export const SnapshotSchema = z.object({
    sources: z.array(SourceSchema),
    // The feed's items are read page by page (`GET /feed`); the snapshot says how many each scope holds.
    counts: FeedCountsSchema,
    settings: SettingsSchema,
    // Whether the reader may change sources and start runs (a maintainer or the owner, or nobody signed in).
    canWrite: z.boolean(),
    uncurated: z.number().int().min(0),
    publishing: PublishingSchema,
    peers: z.array(PeerViewSchema),
    // Whether sources are being read right now: the feed says so rather than showing an empty list while they arrive.
    reading: z.boolean(),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;
export const SourceToggleSchema = z.object({ enabled: z.boolean() });
export const RefreshSchema = z.object({ source: z.string().max(100).optional() });
// `items` is `GET /items/<id>` (one envelope with its original) and `POST /items/<id>/verify` (check it again).
// `withdraw` takes back an entry of the v1 log, `retract` one of the v2 log.
export const routes = { snapshot: "/snapshot", feed: "/feed", items: "/items", refresh: "/refresh", sources: "/sources", curate: "/curate", publish: "/publish", withdraw: "/withdraw", retract: "/retract", peers: "/peers", discover: "/discover", starter: "/starter" } as const;
