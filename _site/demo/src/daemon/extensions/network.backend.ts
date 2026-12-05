import type { RawContext } from "@intentic/contract-serve";
import { json } from "../../transport";
import { FEED_IDS, type FeedEnvelope, feedEnvelopes, verifiedAgain } from "./network.feed";

// The Network extension's backend namespace (its src/server/routes.ts): acme-shop reads Bluesky, Lobsters, a few feeds,
// an Atlas registry, a Nostr key, two other sandboxes' intentic-network/1 logs, one of which was caught rewriting its
// history, and a cooperative's intentic-network/2 log, and has published to its own v2 log (an article it edited, a
// post approved with a passkey, a post it withdrew), after one post to its older v1 log. The feed's envelopes, one of
// every state a card can be in, are network.feed.ts's. Adding a source, refreshing, paging the feed, opening an envelope,
// checking one again, publishing or withdrawing answers as the backend would.
const NETWORK = `/x/intentic.network`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const now = (): number => Date.now();
const iso = (ago: number): string => new Date(now() - ago).toISOString();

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
    source(`s-coop`, `intentic2`, `coop.energy.example`, `Energy cooperative`, 7 * MINUTE),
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
    },
    {
        sourceId: `s-coop`,
        protocol: 2,
        address: `coop.energy.example`,
        name: `Energy cooperative`,
        fingerprint: `isk2:5c7e9g2j4l6n8q2s4u6w8y2a4c6e8g2j4l6n8q2s4u6w8y2a4c6e`,
        state: `ok`,
        problem: null,
        domainVerified: true,
        passkeyShare: 0.5,
        vouches: [],
        level: 2,
        declared: 18,
        verified: 18,
        witnessed: 1,
        witnesses: 2,
        hasEvidence: false,
        syncedAt: now() - 7 * MINUTE,
    },
];

let waiting: { id: string; kind: string; headline: string; createdAt: number; cosign: string }[] = [];

// The v2 log as the Published tab lists it (its catalog entries, seq 1 and 3, left out): the article edited once, a post
// approved with a passkey, and a post withdrawn (its words erased, the del that took it back after it).
const published = [
    { seq: 6, key: `SocialMediaPosting/3mc2r8wq5n2c`, type: `SocialMediaPosting`, op: `del`, headline: null, at: iso(2 * HOUR), erased: false, current: false, cosigned: false },
    { seq: 5, key: `SocialMediaPosting/3mc2r8wq5n2c`, type: `SocialMediaPosting`, op: `put`, headline: null, at: iso(5 * HOUR), erased: true, current: false, cosigned: false },
    { seq: 4, key: `Article/3mbq2v7hd5e2c`, type: `Article`, op: `put`, headline: `Why acme-shop publishes its supplier audits`, at: iso(20 * HOUR), erased: false, current: true, cosigned: false },
    { seq: 2, key: `SocialMediaPosting/3mbx7q2kz4a2c`, type: `SocialMediaPosting`, op: `put`, headline: `Our storage spec is open: read it and tell us what breaks`, at: iso(26 * HOUR), erased: false, current: true, cosigned: true },
    { seq: 0, key: `Article/3mbq2v7hd5e2c`, type: `Article`, op: `put`, headline: `Why acme-shop publishes its audits`, at: iso(9 * 24 * HOUR), erased: false, current: false, cosigned: false },
];
const earlier = [{ seq: 0, type: `SocialMediaPosting`, headline: `acme-shop is on the Network`, publishedAt: iso(20 * 24 * HOUR), tombstoneOf: null, withdrawn: false, cosigned: false }];

const publishing = () => ({
    size: published.length,
    logUrl: `https://acme-shop.sbx.example/door/intentic.network/v2/log/checkpoint`,
    published,
    waiting,
    earlier: { size: earlier.length, catalogUrl: `https://acme-shop.sbx.example/door/intentic.network/catalog`, published: earlier },
});

// Withdrawing an entry, of the v2 log (`retract`) or the v1 one (`withdraw`): filed for a yes, as the backend files it.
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

const snapshot = () => ({ sources, counts: counts(), settings, canWrite: true, uncurated: kept().filter((entry) => entry.score === null).length, publishing: publishing(), peers: peers(), reading: now() < readingUntil });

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
    // The demo routes by exact path, so each entry that can be withdrawn is a route of its own.
    ...Object.fromEntries([
        ...published.filter((row) => row.current).map((row) => [`POST ${NETWORK}/retract/${row.seq}`, withdrawal(row.headline ?? row.key)]),
        ...earlier.map((row) => [`POST ${NETWORK}/withdraw/${row.seq}`, withdrawal(row.headline)]),
    ]),
    [`GET ${NETWORK}/discover`]: () =>
        json({ hits: [{ address: `heat.coop.example`, name: `Heat cooperative`, types: [`Article`], keywords: [`energy`, `heat pumps`], languages: [`pl`], via: `guide.coop.example` }] }),
} satisfies Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>>;
