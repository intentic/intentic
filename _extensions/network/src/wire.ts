import { AgentRunPickSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { BridgeItemSchema, RecordTypeSchema } from "./server/records.js";

// `intentic` follows another sandbox's intentic-network/1 log (peers/), `intentic4` an intentic-network/4 author by its
// author id or a locator (node/follow/). `intentic2` (an author's intentic-network/2 log) and `intentic3` (an
// intentic-network/3 author) are no longer read: such a source moves to `intentic4` on its next read when its locator
// proves a v4 author (node/follow/migrate.ts), and stays, saying why, when it cannot.
export const SourceKindSchema = z.enum(["rss", "bluesky", "nostr", "atlas", "intentic", "intentic2", "intentic3", "intentic4"]);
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
    // What it does for others on intentic-network/4 (node/roles/): each role off until the owner turns it on.
    roleShelter: z.boolean().default(false),
    shelterAuthors: z.string().max(8000).default(``),
    roleRegistry: z.boolean().default(false),
    registryAuthors: z.string().max(8000).default(``),
    registryTypes: z.string().max(2000).default(``),
    registryLanguages: z.string().max(400).default(``),
    roleGuide: z.boolean().default(false),
    guideSeeds: z.string().max(8000).default(``),
    refused: z.string().max(8000).default(``),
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
// One envelope of this sandbox's own intentic-network/4 author, as the Published tab lists it (node/node-service.ts
// `overview`). An envelope names no operation: what it does is read from its record.
export const PublishedEntrySchema = z.object({
    // The envelope's id, which withdrawing names, and its count on the device key that signed it.
    id: z.string(),
    n: z.number(),
    // The record key it is a version at (`<Type>/<rkey>`, derived from the record; a DeleteAction's is the key it takes
    // down), or null for a one-off.
    key: z.string().nullable(),
    // Its record's schema.org type.
    type: z.string(),
    // What it reads as: a headline, a post's opening, a name; null for a husk or a wordless record.
    headline: z.string().nullable(),
    at: z.string(),
    // For a DeleteAction, what it takes down (`inp://<author>/<Type>/<rkey>` or `inp://<author>/<envelope id>`).
    deletes: z.string().nullable(),
    // Only its husk is left (`{ head, sig }`): its words are gone, its count stays accounted for.
    husk: z.boolean(),
    // A DeleteAction covered it (else, when it is a husk, a later version replaced it).
    deleted: z.boolean(),
    // It is the version its key holds now (or a one-off that stands); a later version makes it history.
    current: z.boolean(),
    // A person approved it with a passkey.
    cosigned: z.boolean(),
});
export type PublishedEntry = z.infer<typeof PublishedEntrySchema>;
// One envelope of the intentic-network/3 author this sandbox published as before (node/earlier/earlier-v3.ts): read-only.
export const V3PublishedEntrySchema = z.object({
    id: z.string(),
    n: z.number(),
    key: z.string(),
    type: z.string(),
    op: z.enum([`put`, `del`]),
    headline: z.string().nullable(),
    at: z.string(),
    erased: z.boolean(),
    current: z.boolean(),
    cosigned: z.boolean(),
});
export type V3PublishedEntry = z.infer<typeof V3PublishedEntrySchema>;
export const V3PublishingSchema = z.object({ size: z.number().int().min(0), author: z.string().optional(), published: z.array(V3PublishedEntrySchema) });
export type V3Publishing = z.infer<typeof V3PublishingSchema>;
// One entry of the intentic-network/2 log this sandbox published to before (node/earlier/earlier-v2.ts): read-only.
export const V2PublishedEntrySchema = z.object({
    seq: z.number(),
    key: z.string(),
    type: z.string(),
    op: z.enum([`put`, `del`]),
    headline: z.string().nullable(),
    at: z.string(),
    erased: z.boolean(),
    current: z.boolean(),
    cosigned: z.boolean(),
});
export type V2PublishedEntry = z.infer<typeof V2PublishedEntrySchema>;
export const V2PublishingSchema = z.object({ size: z.number().int().min(0), published: z.array(V2PublishedEntrySchema) });
export type V2Publishing = z.infer<typeof V2PublishingSchema>;
// One of this author's shelters (listed in its `Person/self`), as it last reached it (node/client/shelter-client.ts): the
// shelter's own author id once its catalog checked out, how many of this author's counts it holds of how many there are,
// when this sandbox last pushed there and pulled its inbox, and what went wrong.
export const ShelterLinkSchema = z.object({
    url: z.string(),
    holder: z.string().nullable(),
    held: z.number().int().min(0),
    known: z.number().int().min(0),
    pushedAt: z.number().nullable(),
    pulledAt: z.number().nullable(),
    pulled: z.number().int().min(0),
    error: z.string().nullable(),
});
export type ShelterLink = z.infer<typeof ShelterLinkSchema>;
// This sandbox's own records, as the Published tab shows them: its intentic-network/4 author, what waits for a yes (for
// either place), and what it published before: its intentic-network/3 author and its intentic-network/2 log (both
// read-only), and the intentic-network/1 log (an entry still withdrawable).
export const PublishingSchema = z.object({
    // How many envelopes it lists: the author's own less the catalog the node writes by itself.
    size: z.number().int().min(0),
    // This sandbox's author id (inp://<author>), once it has signed its inception; absent before, or with no identity.
    author: z.string().optional(),
    // Where anyone reads and verifies it (its signed catalog door); absent when the daemon names no identity.
    catalogUrl: z.string().optional(),
    // Why nothing can be written now (a key change its key set cannot follow), when that is so.
    problem: z.string().optional(),
    // Newest first; the catalog the node keeps by itself is left out.
    published: z.array(PublishedEntrySchema),
    // The shelters its `Person/self` lists now, first preferred: where each new envelope is pushed and its inbox is pulled.
    shelters: z.array(ShelterLinkSchema).default([]),
    waiting: z.array(WaitingSchema),
    earlier: z.object({ v3: V3PublishingSchema, v2: V2PublishingSchema, v1: V1PublishingSchema.omit({ waiting: true }) }),
});
export type Publishing = z.infer<typeof PublishingSchema>;
export const SheltersRequestSchema = z.object({ shelters: z.array(z.string().trim().min(1).max(2048)).max(8) });
export const PublishRequestSchema = z.object({
    type: z.enum([`SocialMediaPosting`, `Article`, `BlogPosting`]).default(`SocialMediaPosting`),
    headline: z.string().trim().max(300).optional(),
    text: z.string().trim().min(1).max(20_000),
    keywords: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
    // To publish a new version of one of this author's records: its `identifier`, the rkey in its reference
    // (inp://<author>/<Type>/<rkey>). The new version replaces it everywhere it is read.
    identifier: z.string().regex(/^[A-Za-z0-9._~:-]{1,128}$/u).optional(),
});
// How much of one device key's public counts this sandbox holds, of the highest count any holder showed it, and whether
// two different envelopes at one count flagged the key (a cloned or stolen key; both are kept).
export const CoverageKeySchema = z.object({ key: z.string(), held: z.number().int().min(0), max: z.number().int().min(0), flagged: z.boolean() });
export type CoverageKey = z.infer<typeof CoverageKeySchema>;
// One holder a read of an intentic-network/4 author weighed (node/client/holders.ts): where its doors are, how the reader
// came to it, what it holds of the author against the highest counts known (claimed: a registry's signed catalog, or the
// heads its door answered), whether the read took envelopes from it, and a spot check of its claim when one was made.
export const HolderViewSchema = z.object({
    url: z.string(),
    // The author's own node, a shelter its profile lists, a registry a guide named (`via`), or one known otherwise.
    role: z.enum([`own`, `shelter`, `registry`, `other`]),
    via: z.string().optional(),
    held: z.number().int().min(0),
    known: z.number().int().min(0),
    // It answered this read, and the read took envelopes from it.
    answered: z.boolean(),
    used: z.boolean(),
    // A spot check of the counts it claims: passed, or failed with the counts it could not back (it then ranks last here).
    check: z.enum([`passed`, `failed`]).optional(),
    missed: z.array(z.number()).optional(),
});
export type HolderView = z.infer<typeof HolderViewSchema>;
// A followed sandbox's v1 log, an intentic-network/4 author, or a v2 or v3 source still waiting to move to v4, as the Peers
// tab shows it (peers/peer-view.ts, node/follow/follow-view.ts).
export const PeerViewSchema = z.object({
    sourceId: z.string(),
    // What it follows: a sandbox's intentic-network/1 log, an intentic-network/4 author, or a v2 log or a v3 author not
    // moved yet (listed as its last read left it, with why it has not moved).
    protocol: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    address: z.string(),
    name: z.string(),
    // A v1 log's key fingerprint; an intentic-network/4 (or a waiting v3) author's id.
    fingerprint: z.string(),
    state: z.enum([`ok`, `held`, `equivocation`]),
    problem: z.string().nullable(),
    domainVerified: z.boolean(),
    passkeyShare: z.number(),
    vouches: z.array(z.object({ issuer: z.string(), trusted: z.boolean(), claims: z.record(z.string(), z.string()) })),
    level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    // v1: the checkpoint's size and the entries verified. v4: the highest counts known and the envelopes (husks included)
    // held, summed.
    declared: z.number(),
    verified: z.number(),
    witnessed: z.number(),
    witnesses: z.number(),
    hasEvidence: z.boolean(),
    syncedAt: z.number().nullable(),
    // v4: coverage per device key, and the holders it was read from (its own node first).
    coverage: z.array(CoverageKeySchema).optional(),
    holders: z.array(z.string()).optional(),
    // v4: every holder the last read weighed, best coverage first, with what it held and whether it was used.
    ranked: z.array(HolderViewSchema).optional(),
});
export type PeerView = z.infer<typeof PeerViewSchema>;
// WHAT THIS SANDBOX DOES FOR OTHERS on intentic-network/4 (node/roles/roles-view.ts), as the Roles tab shows it.
const ShelteredViewSchema = z.object({
    author: z.string(),
    // How the owner named it in `shelterAuthors` (an author id, or the address it was found at).
    named: z.string(),
    name: z.string().nullable(),
    // Its envelopes held here and their bytes, against the bound per author; deliveries waiting in its inbox.
    held: z.number().int().min(0),
    bytes: z.number().int().min(0),
    waiting: z.number().int().min(0),
});
export const ScopedViewSchema = z.object({
    author: z.string(),
    name: z.string().nullable(),
    why: z.enum([`follows`, `named`, `sheltered`, `type`, `language`]),
    // Envelopes held of the highest counts known, and the missing counts as ranges per device key.
    held: z.number().int().min(0),
    known: z.number().int().min(0),
    gaps: z.array(z.object({ key: z.string(), ranges: z.array(z.tuple([z.number(), z.number()])) })),
    syncedAt: z.number().nullable(),
    holders: z.array(HolderViewSchema),
    problem: z.string().nullable(),
});
export type ScopedView = z.infer<typeof ScopedViewSchema>;
const GuideHolderViewSchema = z.object({
    url: z.string(),
    holder: z.string().nullable(),
    via: z.enum([`seed`, `announce`, `gossip`]),
    roles: z.array(z.string()),
    authors: z.number().int().min(0),
    fetchedAt: z.number().nullable(),
    problem: z.string().nullable(),
});
export const RolesViewSchema = z.object({
    // Where this sandbox's signed catalog is read, naming the roles it plays.
    catalogUrl: z.string().optional(),
    shelter: z.object({
        on: z.boolean(),
        authors: z.array(ShelteredViewSchema),
        // Names in `shelterAuthors` that could not be resolved to an author, each with why.
        unresolved: z.array(z.object({ named: z.string(), problem: z.string() })),
        limits: z.object({ authorBytes: z.number(), inboxCount: z.number(), inboxBytes: z.number() }),
    }),
    registry: z.object({
        on: z.boolean(),
        types: z.array(z.string()),
        languages: z.array(z.string()),
        authors: z.array(ScopedViewSchema),
        syncedAt: z.number().nullable(),
    }),
    guide: z.object({
        on: z.boolean(),
        holders: z.array(GuideHolderViewSchema),
        authors: z.number().int().min(0),
        pages: z.number().int().min(0),
        crawledAt: z.number().nullable(),
    }),
    // The guides this sandbox asks as a reader.
    guides: z.array(z.string()),
    refused: z.array(z.object({ subject: z.string(), value: z.string(), note: z.string().optional() })),
});
export type RolesView = z.infer<typeof RolesViewSchema>;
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
    roles: RolesViewSchema,
    // Whether sources are being read right now: the feed says so rather than showing an empty list while they arrive.
    reading: z.boolean(),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;
export const SourceToggleSchema = z.object({ enabled: z.boolean() });
export const RefreshSchema = z.object({ source: z.string().max(100).optional() });
// `items` is `GET /items/<id>` (one envelope with its original) and `POST /items/<id>/verify` (check it again).
// `withdraw` takes back an entry of the v1 log, `retract` a record of this sandbox's intentic-network/4 author (by the id
// of the envelope that holds it now: a DeleteAction by key takes it down).
// `shelters` files the author's `Person/self` with the shelters given, for a yes; `roles/sync` runs the roles' work now.
// The title a curator run wears on the agents board: the backend names the turn with it (server/curator.ts), and the
// feed's Curate now stands in under the same words while the start is answered, so the one card hands over to the other.
export const CURATOR_TITLE = "Curate the Network feed";
// The model job its runs are booked on, and what a press of its button may name for one run: another model than the job's,
// and a time to send it.
export const CURATOR_JOB = "network-curator";
export const CuratePressSchema = z.object({ pick: AgentRunPickSchema, sendAt: z.number().int().positive().optional(), sendAtReopen: z.boolean().optional() });
export type CuratePress = Partial<z.infer<typeof CuratePressSchema>>;
export const routes = { snapshot: "/snapshot", feed: "/feed", items: "/items", refresh: "/refresh", sources: "/sources", curate: "/curate", publish: "/publish", withdraw: "/withdraw", retract: "/retract", peers: "/peers", discover: "/discover", starter: "/starter", shelters: "/shelters", roles: "/roles" } as const;
