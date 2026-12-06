import type { RawContext } from "@intentic/contract-serve";
import { json } from "../../transport";
import { COOP_AUTHOR, COOP_PHONE, FEED_IDS, type FeedEnvelope, feedEnvelopes, verifiedAgain } from "./network.feed";

// The Network extension's backend namespace (its src/server/routes.ts): acme-shop reads Bluesky, Lobsters, a few feeds,
// an Atlas registry, a Nostr key, two other sandboxes' intentic-network/1 logs, one of which was caught rewriting its
// history, a cooperative's intentic-network/4 envelopes (read from two holders, one device key with a gap), a depot's
// intentic-network/2 log and a grid operator's intentic-network/3 author the backend could not move to v4 yet, so they
// are no longer read. It publishes as its own v4 author (an article it edited, its first version now a husk, a post
// approved with a passkey, a post it withdrew, a husk and the DeleteAction that took it down), after posts as its v3
// author, two entries to its v2 log and one post to its v1 log. The feed's envelopes, one of every state a card can be in, are network.feed.ts's. Adding a
// source, refreshing, paging the feed, opening an envelope, checking one again, publishing or withdrawing answers as the
// backend would.
const NETWORK = `/x/intentic.network`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const now = (): number => Date.now();
const iso = (ago: number): string => new Date(now() - ago).toISOString();

// acme-shop's own author id (`ia` and 52 base32 characters, the hash of its inception), the v3 author it published as
// before (`ik…`, a key id), and the cooperative's second device key.
const ACME_AUTHOR = `iaiobepcnf27kps7izanqpygtfzmpo3bnaguwmnvywvof4ugxfjyvl`;
const ACME_V3_AUTHOR = `ikiobepcnf27kps7izanqpygtfzmpo3bnaguwmnvywvof4ugxfjyvl`;
const COOP_LAPTOP = `ikli5fmafef4ek32pa75vqjcq3hc2r7s2u3fab6oh6t3bk6frmkyy4`;
// The authors the Roles tab shows: a shelter acme-shop pushes to, its staff and a heat cooperative it holds for others,
// and one it refused.
const SHELTER_AUTHOR = `ia6lzo3aryrii6gpibv7lhqwjmywkwa3ywfsmunjergemrkrvbsmrr`;
const STAFF_AUTHOR = `iavo2mfy6upmzih3naakotb7smwlc7u2apcuylljhvnscgegxypgsd`;
const HEAT_AUTHOR = `iabgi3cjxgghi32o55t73eg6f4rfbqbjyzd7admb4cgli737vni42x`;
const SPAM_AUTHOR = `iaetxxco2illgptyikwdsrwpw5rdyimeinaqicmo7i55tvnhmrzreg`;

// Why the depot's v2 source and the grid operator's v3 one have not moved to v4, as the backend says it
// (node/follow/migrate.ts): the depot serves no v4 catalog yet, and the grid operator was followed by its v3 author id
// alone, which names nothing in v4.
const DEPOT_WAITING = `this intentic-network/2 source cannot move to intentic-network/4 yet: depot.energy.example serves no intentic-network/4 catalog (no such door)`;
const GRID_V3_AUTHOR = `ikujzdegxdncf32epf3dhodzdocis2jhtlgmxgedn73u55xtplpft7`;
const GRID_WAITING = `this intentic-network/3 source follows the author id ${GRID_V3_AUTHOR}, which an intentic-network/4 author does not keep (its id starts with ia…), and no host or domain is known to find it by: follow it again by its host, domain or new author id`;

const source = (id: string, kind: string, address: string, label: string, polledAgo: number, lastError: string | null = null, icon: string | null = null) => ({
    id,
    kind,
    address,
    label,
    schemaType: `Article`,
    enabled: true,
    createdAt: now() - 30 * 24 * HOUR,
    lastPollAt: now() - polledAgo,
    nextPollAt: now() + 20 * MINUTE,
    failures: lastError === null ? 0 : 2,
    lastError,
    etag: null,
    lastModified: null,
    icon,
});

let sources = [
    source(`s-bsky`, `bluesky`, `bsky.app`, `Bluesky`, 4 * MINUTE),
    source(`s-lobsters`, `rss`, `https://lobste.rs/rss`, `Lobsters`, 9 * MINUTE),
    source(`s-energy`, `rss`, `https://energy-weekly.example/feed.xml`, `Energy Weekly`, 8 * MINUTE),
    source(`s-atlas`, `atlas`, `https://registry.atlas.example`, `Atlas registry`, 15 * MINUTE),
    source(`s-lab`, `intentic`, `lab.acme-research.example`, `Acme Research lab`, 6 * MINUTE),
    source(`s-nostr`, `nostr`, `7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e`, `fiatjaf`, 12 * MINUTE),
    source(`s-mirror`, `intentic`, `sandbox-k3v9.sbx.example`, `Grid watch`, 40 * MINUTE),
    source(`s-blog`, `rss`, `https://old-blog.example/rss`, `Old blog`, 2 * HOUR, `Source returned HTTP 404`),
    source(`s-coop`, `intentic4`, `coop.energy.example`, `Energy cooperative`, 7 * MINUTE),
    source(`s-depot`, `intentic2`, `depot.energy.example`, `Energy depot`, 25 * MINUTE, DEPOT_WAITING),
    source(`s-grid`, `intentic3`, GRID_V3_AUTHOR, `Grid operator`, 3 * HOUR, GRID_WAITING),
];

// Every holder the last read of the cooperative weighed, best coverage first: its own node, a registry the guide named
// (spot check passed), and one that claimed a count it could not back, ranked last.
const COOP_RANKED = [
    { url: `https://coop.energy.example/door/intentic.network/v4/`, role: `own`, held: 17, known: 18, answered: true, used: true },
    { url: `https://mirror.coop.example/door/intentic.network/v4/`, role: `registry`, via: `https://guide.coop.example/door/intentic.network/v4/`, held: 16, known: 18, answered: true, used: true, check: `passed` },
    { url: `https://cheap-index.example/door/intentic.network/v4/`, role: `registry`, via: `https://guide.coop.example/door/intentic.network/v4/`, held: 18, known: 18, answered: true, used: false, check: `failed`, missed: [12] },
];

const peers = () => [
    {
        sourceId: `s-lab`,
        protocol: 1,
        address: `lab.acme-research.example`,
        name: `Acme Research lab`,
        fingerprint: `isk1:3k2vqz7m5n4c8d6f2h9j3k5l7m9n2p4q6r8s2t4v6w8x2y4z6a8b`,
        state: `ok`,
        problem: null,
        domainVerified: true,
        passkeyShare: 0.8,
        vouches: [{ issuer: `Polish Energy Cooperative`, trusted: true, claims: { kind: `organisation`, verifiedBy: `document`, country: `PL` } }],
        level: 3,
        declared: 12,
        verified: 12,
        witnessed: 2,
        witnesses: 2,
        hasEvidence: false,
        syncedAt: now() - 6 * MINUTE,
        coverage: [],
        holders: [],
    },
    {
        sourceId: `s-mirror`,
        protocol: 1,
        address: `sandbox-k3v9.sbx.example`,
        name: `Grid watch`,
        fingerprint: `isk1:7a2b4c6d8e2f4g6h8j2k4l6m8n2p4q6r8s2t4v6w8x2y4z6a8b2c4d`,
        state: `equivocation`,
        problem: `its entries do not hash to the root it signed: its history was rewritten`,
        domainVerified: false,
        passkeyShare: 0,
        vouches: [],
        level: 0,
        declared: 31,
        verified: 27,
        witnessed: 0,
        witnesses: 2,
        hasEvidence: true,
        syncedAt: now() - 40 * MINUTE,
        coverage: [],
        holders: [],
    },
    // A v4 author: `declared` is the sum of its device keys' highest counts known, `verified` the envelopes held; its
    // phone's twelfth envelope is not held yet (a gap, shown, not judged).
    {
        sourceId: `s-coop`,
        protocol: 4,
        address: `coop.energy.example`,
        name: `Energy cooperative`,
        fingerprint: COOP_AUTHOR,
        state: `ok`,
        problem: null,
        domainVerified: true,
        passkeyShare: 0.5,
        vouches: [],
        level: 2,
        declared: 18,
        verified: 17,
        witnessed: 0,
        witnesses: 0,
        hasEvidence: false,
        syncedAt: now() - 7 * MINUTE,
        coverage: [
            { key: COOP_PHONE, held: 11, max: 12, flagged: false },
            { key: COOP_LAPTOP, held: 6, max: 6, flagged: false },
        ],
        holders: [`https://coop.energy.example/door/intentic.network/v4/`, `https://mirror.coop.example/door/intentic.network/v4/`],
        // Every holder the last read weighed, best coverage first.
        ranked: COOP_RANKED,
    },
    ...waitingPeers(),
];

// The sources the backend could not move to v4 yet, listed as their last read left them.
const waitingPeers = () => [
    // A v2 source the backend could not move to v4 yet: no longer read, listed as its last v2 read left it, with why it
    // has not moved (its source's last error).
    {
        sourceId: `s-depot`,
        protocol: 2,
        address: `depot.energy.example`,
        name: `Energy depot`,
        fingerprint: `isk2:trctfpo5oejel4tr55dcy4wlbtyymaady3whqhjd56jo36zootvp`,
        state: `ok`,
        problem: DEPOT_WAITING,
        domainVerified: true,
        passkeyShare: 0,
        vouches: [],
        level: 1,
        declared: 9,
        verified: 9,
        witnessed: 1,
        witnesses: 2,
        hasEvidence: false,
        syncedAt: now() - 25 * MINUTE,
        coverage: [],
        holders: [],
    },
    // A v3 author followed by its v3 id alone: nothing in v4 answers to that id, so it waits, saying why, until the
    // owner follows it again by its host.
    {
        sourceId: `s-grid`,
        protocol: 3,
        address: GRID_V3_AUTHOR,
        name: `Grid operator`,
        fingerprint: GRID_V3_AUTHOR,
        state: `ok`,
        problem: GRID_WAITING,
        domainVerified: false,
        passkeyShare: 0,
        vouches: [],
        level: 0,
        declared: 0,
        verified: 0,
        witnessed: 0,
        witnesses: 0,
        hasEvidence: false,
        syncedAt: now() - 3 * HOUR,
        coverage: [],
        holders: [],
    },
];

let waiting: { id: string; kind: string; headline: string; createdAt: number; cosign: string }[] = [];

// acme-shop's v4 envelopes as the Published tab lists them, newest first, by envelope id and count on its device key
// (count 6, its catalog, left out): an article edited once (its first version a husk now, replaced), a post approved
// with a passkey, and a post withdrawn (its husk, and the DeleteAction at its key that took it down).
const published = [
    { id: `d7646be87d2738f48fe1c09af719ef8653ecc050503931c79f0d461c8eba401d`, n: 5, key: `SocialMediaPosting/3mc2r8wq5n2c`, type: `DeleteAction`, headline: null, at: iso(2 * HOUR), deletes: `inp://${ACME_AUTHOR}/SocialMediaPosting/3mc2r8wq5n2c`, husk: false, deleted: false, current: true, cosigned: false },
    { id: `109103fdff6106c54eba93df8febe0999994d52bd5ba84215c8d79c34fa02da7`, n: 4, key: `SocialMediaPosting/3mc2r8wq5n2c`, type: `SocialMediaPosting`, headline: null, at: iso(5 * HOUR), deletes: null, husk: true, deleted: true, current: false, cosigned: false },
    { id: `92611c8d66290045e3dfccfe82123ab09c3c6aa61cdbc77f34822373a9cef575`, n: 3, key: `Article/3mbq2v7hd5e2c`, type: `Article`, headline: `Why acme-shop publishes its supplier audits`, at: iso(20 * HOUR), deletes: null, husk: false, deleted: false, current: true, cosigned: false },
    { id: `223393339629f2e7bb7db3656264f9362fb39b51765e2b14f2e1229f599ac27c`, n: 2, key: `SocialMediaPosting/3mbx7q2kz4a2c`, type: `SocialMediaPosting`, headline: `Our storage spec is open: read it and tell us what breaks`, at: iso(26 * HOUR), deletes: null, husk: false, deleted: false, current: true, cosigned: true },
    { id: `9baf5ad99770cec0828e64de23e200f229b7f9d632899d1231a0cde98e743d23`, n: 1, key: `Article/3mbq2v7hd5e2c`, type: `Article`, headline: null, at: iso(4 * 24 * HOUR), deletes: null, husk: true, deleted: false, current: false, cosigned: false },
];

// The v3 author it published as before v4 (read-only now, under its old `ik…` id): a post and the profile.
const earlierV3 = [
    { id: `5b0f7a3c9e1d42b68f0a7c3e5d9b1f4a6c8e0d2b4f6a8c0e2d4b6f8a0c2e4d6b`, n: 2, key: `SocialMediaPosting/3ma6t2kq9w4c`, type: `SocialMediaPosting`, op: `put`, headline: `Battery recycling partners, listed`, at: iso(8 * 24 * HOUR), erased: false, current: true, cosigned: false },
    { id: `e3c1a5b7d9f2e4c6a8b0d2f4e6a8c0b2d4f6e8a0c2b4d6f8e0a2c4b6d8f0a2c4`, n: 1, key: `Person/self`, type: `Person`, op: `put`, headline: `acme-shop`, at: iso(9 * 24 * HOUR), erased: false, current: true, cosigned: false },
];

// The v2 log it published to before (its catalog entry, seq 1, left out), read-only now, and the v1 log before that.
const earlierV2 = [
    { seq: 2, key: `SocialMediaPosting/3m9z4kq2wv7c`, type: `SocialMediaPosting`, op: `put`, headline: `Supplier audit, first round: what we found`, at: iso(12 * 24 * HOUR), erased: false, current: true, cosigned: true },
    { seq: 0, key: `Person/acme-shop`, type: `Person`, op: `put`, headline: `acme-shop`, at: iso(15 * 24 * HOUR), erased: false, current: true, cosigned: false },
];
const earlierV1 = [{ seq: 0, type: `SocialMediaPosting`, headline: `acme-shop is on the Network`, publishedAt: iso(20 * 24 * HOUR), tombstoneOf: null, withdrawn: false, cosigned: false }];

// The shelters acme-shop's profile names, first preferred: one up to date, one that refused the last push.
const shelters = [
    { url: `https://shelter.coop.example/door/intentic.network/v4/`, holder: SHELTER_AUTHOR, held: 6, known: 6, pushedAt: now() - 3 * MINUTE, pulledAt: now() - 30 * MINUTE, pulled: 2, error: null },
    { url: `https://backup-shelter.example/door/intentic.network/v4/`, holder: null, held: 4, known: 6, pushedAt: now() - 2 * HOUR, pulledAt: null, pulled: 0, error: `https://backup-shelter.example/door/intentic.network/v4/push refused: this shelter does not admit ${ACME_AUTHOR}` },
];

// The roles acme-shop plays for others: a shelter for two authors, a registry keeping the cooperative (one gap) and the
// authors the guide lists in Polish. Its guide role is off.
const roles = () => ({
    catalogUrl: `https://acme-shop.sbx.example/door/intentic.network/v4/catalog`,
    shelter: {
        on: settings.roleShelter,
        authors: [
            { author: STAFF_AUTHOR, named: `staff.acme-shop.example`, name: `acme-shop staff`, held: 42, bytes: 1_800_000, waiting: 3 },
            { author: COOP_AUTHOR, named: COOP_AUTHOR, name: `Energy cooperative`, held: 18, bytes: 620_000, waiting: 0 },
        ],
        unresolved: [{ named: `old-laptop.acme-shop.example`, problem: `old-laptop.acme-shop.example did not answer` }],
        limits: { authorBytes: 64 * 1024 * 1024, inboxCount: 1000, inboxBytes: 16 * 1024 * 1024 },
    },
    registry: {
        on: settings.roleRegistry,
        types: [`Article`],
        languages: [`pl`],
        authors: [
            {
                author: COOP_AUTHOR,
                name: `Energy cooperative`,
                why: `follows`,
                held: 17,
                known: 18,
                gaps: [{ key: COOP_PHONE, ranges: [[9, 9]] }],
                syncedAt: now() - 7 * MINUTE,
                holders: COOP_RANKED,
                problem: null,
            },
            { author: HEAT_AUTHOR, name: `Heat cooperative`, why: `language`, held: 8, known: 8, gaps: [], syncedAt: now() - 12 * MINUTE, holders: [{ url: `https://heat.coop.example/door/intentic.network/v4/`, role: `own`, held: 8, known: 8, answered: true, used: true }], problem: null },
        ],
        syncedAt: now() - 7 * MINUTE,
    },
    guide: { on: settings.roleGuide, holders: [], authors: 0, pages: 0, crawledAt: null },
    guides: [`https://guide.coop.example/door/intentic.network/v4/`],
    refused: [{ subject: `inp://${SPAM_AUTHOR}`, value: `spam`, note: `posts the same link everywhere` }],
});

const publishing = () => ({
    size: published.length,
    author: ACME_AUTHOR,
    catalogUrl: `https://acme-shop.sbx.example/door/intentic.network/v4/catalog`,
    published,
    shelters,
    waiting,
    earlier: {
        v3: { size: earlierV3.length, author: ACME_V3_AUTHOR, published: earlierV3 },
        v2: { size: earlierV2.length, published: earlierV2 },
        v1: { size: earlierV1.length, catalogUrl: `https://acme-shop.sbx.example/door/intentic.network/catalog`, published: earlierV1 },
    },
});

// Withdrawing an envelope by its id (`retract`) or a v1 entry by its position (`withdraw`): filed for a yes, as the
// backend files it.
const withdrawal = (headline: string) => () => {
    const id = `network-demo-${waiting.length + 1}`;
    waiting = [...waiting, { id, kind: `withdraw`, headline, createdAt: now(), cosign: `offered` }];
    return json({ approval: id });
};

const settings = {
    curationRules: `Prefer measurements and primary sources about energy storage and grid markets. Drop opinion without data.`,
    pollMinutes: 30,
    retentionDays: 30,
    maxItems: 10000,
    nostrRelays: `wss://relay.damus.io\nwss://nos.lol`,
    autoCurate: false,
    curateBatches: 4,
    requirePasskey: false,
    authorName: ``,
    catalogKeywords: `energy, storage`,
    catalogLanguages: `en, pl`,
    witnesses: `witness.coop.example\nsandbox-w2.sbx.example`,
    guides: `guide.coop.example`,
    trustedIssuers: ``,
    witnessMode: false,
    mirrorMode: false,
    guideMode: false,
    roleShelter: true,
    shelterAuthors: `staff.acme-shop.example\n${COOP_AUTHOR}\nold-laptop.acme-shop.example`,
    roleRegistry: true,
    registryAuthors: ``,
    registryTypes: `Article`,
    registryLanguages: `pl`,
    roleGuide: false,
    guideSeeds: ``,
    refused: `${SPAM_AUTHOR} spam posts the same link everywhere`,
};

// The starters' first read, as the backend does it on the feed's open: a few seconds of "reading", then what it brought.
let readingUntil = 0;
// What a check run again changed, by envelope id.
const rechecked = new Map<string, FeedEnvelope>();

// A removed source takes its items with it, as in the backend; while the starters are first read, nothing has landed.
const kept = (): FeedEnvelope[] =>
    now() < readingUntil ? [] : feedEnvelopes(now()).map((entry) => rechecked.get(entry.id) ?? entry).filter((entry) => sources.some((known) => known.id === entry.sourceId));

const POSTS = new Set([`SocialMediaPosting`, `Comment`]);
const ARTICLES = new Set([`Article`, `BlogPosting`]);
const inScope = (entry: FeedEnvelope, scope: string): boolean => {
    const type = entry.record[`@type`];
    if (scope === `posts`) {
        return POSTS.has(type);
    }
    if (scope === `articles`) {
        return ARTICLES.has(type);
    }
    if (scope === `signed`) {
        return entry.proof.status === `verified`;
    }
    if (scope.startsWith(`source:`)) {
        return entry.sourceId === scope.slice(`source:`.length);
    }
    return scope.startsWith(`topic:`) ? entry.labels.includes(scope.slice(`topic:`.length)) : true;
};

const counts = () => {
    const all = kept();
    const topics = new Map<string, number>();
    for (const label of all.flatMap((entry) => entry.labels)) {
        topics.set(label, (topics.get(label) ?? 0) + 1);
    }
    return {
        all: all.length,
        posts: all.filter((entry) => inScope(entry, `posts`)).length,
        articles: all.filter((entry) => inScope(entry, `articles`)).length,
        signed: all.filter((entry) => inScope(entry, `signed`)).length,
        sources: Object.fromEntries(sources.map((known) => [known.id, all.filter((entry) => entry.sourceId === known.id).length])),
        topics: [...topics].map(([label, count]) => ({ label, count })).toSorted((a, b) => b.count - a.count),
    };
};

// GET /feed: the backend's keyset pages, stood in for by an offset the cursor carries.
const feedPage = ({ url }: RawContext): Response => {
    const params = url.searchParams;
    const scope = params.get(`scope`) ?? `all`;
    const words = (params.get(`q`) ?? ``).trim().toLowerCase();
    const limit = Math.min(60, Number(params.get(`limit`) ?? 30));
    const offset = Number(params.get(`cursor`) ?? 0);
    const matching = kept()
        .filter((entry) => inScope(entry, scope))
        .filter((entry) => words === `` || `${entry.record.headline} ${entry.record.text ?? ``} ${entry.record.articleBody ?? ``}`.toLowerCase().includes(words))
        .toSorted((a, b) => (params.get(`order`) === `latest` ? 0 : (b.score ?? 0) - (a.score ?? 0)) || b.publishedAt - a.publishedAt);
    const items = matching.slice(offset, offset + limit).map(({ original: _original, ...rest }) => rest);
    return json({ items, next: offset + limit < matching.length ? String(offset + limit) : null });
};

const snapshot = () => ({ sources, counts: counts(), settings, canWrite: true, uncurated: kept().filter((entry) => entry.score === null).length, publishing: publishing(), peers: peers(), roles: roles(), reading: now() < readingUntil });

export const networkBackend = {
    [`GET ${NETWORK}/snapshot`]: () => json(snapshot()),
    [`GET ${NETWORK}/feed`]: feedPage,
    // One envelope whole, and a check run again (the demo routes by exact path, so each envelope is a route of its own).
    ...Object.fromEntries(
        FEED_IDS.flatMap((id) => [
            [`GET ${NETWORK}/items/${id}`, () => {
                const entry = kept().find((known) => known.id === id);
                return entry === undefined ? json({ error: `No item with that id.` }, 404) : json(entry);
            }],
            [`POST ${NETWORK}/items/${id}/verify`, () => {
                const entry = kept().find((known) => known.id === id);
                if (entry === undefined) {
                    return json({ error: `No item with that id.` }, 404);
                }
                const next = verifiedAgain(entry, now());
                rechecked.set(id, next);
                return json(next);
            }],
        ]),
    ),
    [`POST ${NETWORK}/refresh`]: () => json(snapshot()),
    [`POST ${NETWORK}/curate`]: () => json({ conversationId: `network-curate-demo` }),
    // The starter sources back (the backend's server/starter.ts), once every source was removed.
    [`POST ${NETWORK}/starter`]: () => {
        sources = [
            source(`s-lobsters`, `rss`, `https://lobste.rs/rss`, `Lobsters`, 0),
            source(`s-bsky`, `bluesky`, `bsky.app`, `Bluesky`, 0),
            source(`s-nostr`, `nostr`, `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`, `fiatjaf`, 0),
        ];
        readingUntil = now() + 5 * 1000;
        return json(snapshot());
    },
    // Removing one of the fixture's own sources (the demo routes by exact path, so each id is a route of its own); with
    // all of them gone the views show their empty states and offer the starters.
    ...Object.fromEntries(
        sources.map((entry) => [
            `DELETE ${NETWORK}/sources/${entry.id}`,
            () => {
                sources = sources.filter((other) => other.id !== entry.id);
                return json(snapshot());
            },
        ]),
    ),
    [`POST ${NETWORK}/sources`]: async (context: RawContext) => {
        // SAFETY: the demo's own view sends this body; every field is optional and read with a fallback.
        const body = (await context.request.json()) as { kind?: string; address?: string; label?: string };
        sources = [...sources, source(`s-${sources.length + 1}`, body.kind ?? `rss`, body.address ?? ``, body.label || (body.address ?? ``), 0)];
        return json(snapshot());
    },
    [`POST ${NETWORK}/publish`]: async (context: RawContext) => {
        // SAFETY: the demo's own view sends this body; every field is optional and read with a fallback.
        const body = (await context.request.json()) as { text?: string; headline?: string };
        const id = `network-demo-${waiting.length + 1}`;
        waiting = [...waiting, { id, kind: `publish`, headline: body.headline || (body.text ?? ``).slice(0, 160), createdAt: now(), cosign: `offered` }];
        return json({ approval: id });
    },
    // The demo routes by exact path, so each envelope or entry that can be withdrawn is a route of its own.
    ...Object.fromEntries([
        ...published.filter((row) => row.current && !row.husk && row.type !== `DeleteAction`).map((row) => [`POST ${NETWORK}/retract/${row.id}`, withdrawal(row.headline ?? row.key)]),
        ...earlierV1.map((row) => [`POST ${NETWORK}/withdraw/${row.seq}`, withdrawal(row.headline)]),
    ]),
    // Naming shelters files the profile for a yes, as the backend does; running the roles' work answers the snapshot.
    [`POST ${NETWORK}/shelters`]: () => {
        const id = `network-demo-${waiting.length + 1}`;
        waiting = [...waiting, { id, kind: `publish`, headline: `Set this author's shelters`, createdAt: now(), cosign: `offered` }];
        return json({ approval: id });
    },
    [`POST ${NETWORK}/roles`]: () => json(snapshot()),
    [`GET ${NETWORK}/discover`]: () =>
        json({ hits: [{ address: `heat.coop.example`, name: `Heat cooperative`, types: [`Article`], keywords: [`energy`, `heat pumps`], languages: [`pl`], via: `guide.coop.example` }] }),
} satisfies Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>>;
