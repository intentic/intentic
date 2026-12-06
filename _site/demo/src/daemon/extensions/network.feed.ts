// The Network feed's envelopes for acme-shop's demo (the extension's server/records.ts shapes): one of every state a card
// can be in. A Bluesky repost with a picture, a post with a link card, a quote not checked yet, covered sensitive media;
// a Nostr note signed and bound to its NIP-05 domain; a cooperative's intentic-network/4 envelope checked against its
// author's key set; a sandbox's signed article with the curator's summary and a body to read in place; a link post with
// its discussion; an Atlas work that verified and one whose signature failed; plain unsigned RSS. Pictures are inline
// SVG (the demo reaches no other host); a real record only ever carries https ones.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const svg = (body: string, width = 1200, height = 675): string =>
    `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`)}`;
const face = (hue: number, letter: string): string =>
    svg(`<rect width="96" height="96" fill="hsl(${hue} 55% 40%)"/><text x="48" y="62" font-family="sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text>`, 96, 96);
const CHART = svg(
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0e7490"/><stop offset="1" stop-color="#082f49"/></linearGradient></defs><rect width="1200" height="675" fill="url(#g)"/><polyline fill="none" stroke="#67e8f9" stroke-width="8" points="0,420 100,400 200,430 300,360 400,380 500,300 600,320 700,250 800,280 900,210 1000,240 1100,180 1200,200"/><text x="60" y="110" font-family="sans-serif" font-size="56" font-weight="700" fill="#ecfeff">Grid frequency, 1 Dec</text><text x="60" y="170" font-family="sans-serif" font-size="34" fill="#a5f3fc">50.02 Hz held through the evening peak</text>`,
);
const CONTAINERS = svg(
    `<rect width="1200" height="675" fill="#1f2937"/><rect x="120" y="260" width="300" height="260" rx="12" fill="#f59e0b"/><rect x="450" y="260" width="300" height="260" rx="12" fill="#f59e0b"/><rect x="780" y="260" width="300" height="260" rx="12" fill="#d97706"/><rect x="0" y="520" width="1200" height="155" fill="#374151"/><circle cx="1040" cy="120" r="60" fill="#fde68a"/>`,
);
const VOTE = svg(`<rect width="1200" height="630" fill="#4338ca"/><text x="80" y="340" font-family="sans-serif" font-size="88" font-weight="800" fill="#fff">Open grid data</text>`, 1200, 630);
const HEAT = svg(`<rect width="600" height="600" fill="#7c2d12"/><circle cx="300" cy="300" r="180" fill="#fb923c"/><circle cx="300" cy="300" r="90" fill="#fed7aa"/>`, 600, 600);
const PANEL = svg(`<rect width="600" height="600" fill="#14532d"/><rect x="90" y="140" width="420" height="320" fill="#166534" stroke="#86efac" stroke-width="8"/>`, 600, 600);

const LONG_BODY = [
    `Week twelve of the pilot brought the first full cold snap, and with it the first real test of the storage block's round-trip efficiency under load.`,
    `Across the week the block absorbed 41 MWh from the midday solar surplus and returned 36.5 MWh in the evening peaks, an 89% round trip including the inverter and the auxiliary heating it needed below minus five.`,
    `The raw measurements, at one-second resolution, are attached to this entry as before. They are signed with the lab's key like every entry in this log, so anyone who reads them from a mirror can check they are ours and unchanged.`,
    `Two things surprised us. First, the cells' temperature spread stayed under three degrees all week, better than the model predicted. Second, the dispatch software held back 4 MWh on Thursday because the day-ahead price signal arrived late; we have changed it to fall back on the previous day's curve.`,
    `Next week we start the degradation series: one full cycle a day at a fixed depth, with a capacity test every Sunday.`,
].join(`\n\n`);

const iso = (now: number, ago: number): string => new Date(now - ago).toISOString();

// The record and proof shapes the extension's server/records.ts defines, as far as this fixture fills them.
interface Party {
    readonly "@type": `Person` | `Organization`;
    readonly name: string;
    readonly alternateName?: string;
    readonly identifier?: string;
    readonly image?: string;
    readonly url?: string;
}
interface Media {
    readonly "@type": `ImageObject` | `VideoObject`;
    readonly contentUrl: string;
    readonly caption?: string;
    readonly width?: number;
    readonly height?: number;
}
interface Shared {
    readonly "@type": `WebPage` | `SocialMediaPosting`;
    readonly headline?: string;
    readonly text?: string;
    readonly url?: string;
    readonly image?: string;
    readonly author?: Party;
    readonly datePublished?: string;
}
interface Fields {
    readonly "@type": `SocialMediaPosting` | `Article` | `BlogPosting` | `Comment` | `CreativeWork`;
    readonly headline: string;
    readonly text?: string;
    readonly articleBody?: string;
    readonly url?: string;
    readonly discussionUrl?: string;
    readonly datePublished?: string;
    readonly author?: Party;
    readonly publisher?: Party;
    readonly image?: readonly string[];
    readonly associatedMedia?: readonly Media[];
    readonly sharedContent?: Shared;
    readonly contentRating?: `sensitive`;
}
interface DemoRecord extends Fields {
    readonly "@context": `https://schema.org`;
    readonly sdPublisher: { readonly "@type": `SoftwareApplication`; readonly name: string };
    readonly isBasedOn: readonly string[];
    readonly keywords: readonly string[];
    readonly image: readonly string[];
}
interface Check {
    readonly check: `content-hash` | `signature` | `repo-inclusion` | `log-inclusion` | `key-log` | `key-set` | `witnesses` | `handle` | `domain`;
    readonly ok: boolean;
    readonly value?: string;
}
interface Proof {
    readonly status: `verified` | `failed` | `pending` | `unsigned`;
    readonly scheme: `nostr-schnorr` | `atlas-falcon1024` | `atproto-repo` | `intentic-log` | `intentic-envelope` | `https`;
    readonly signer?: string;
    readonly binding?: { readonly kind: `key` | `domain` | `handle` | `sandbox`; readonly value: string; readonly verified: boolean; readonly level?: number };
    readonly via?: string;
    readonly checks: readonly Check[];
    readonly detail?: string;
    readonly checkedAt?: number;
}
interface Envelope {
    readonly id: string;
    readonly sourceId: string;
    readonly ago: number;
    readonly record: DemoRecord;
    readonly proof: Proof;
    readonly original?: unknown;
    readonly score?: number;
    readonly summary?: string;
    readonly labels?: readonly string[];
}

const record = (via: string, fields: Fields): DemoRecord => ({
    "@context": `https://schema.org`,
    sdPublisher: { "@type": `SoftwareApplication`, name: `intentic.network/${via}` },
    isBasedOn: [via],
    keywords: [],
    image: [],
    ...fields,
});

const BSKY_DID = `did:plc:z72i7hdynmk6r22z27h6tvur`;
const GRID_DID = `did:plc:4grd5xpl0r3r7nqk2v1c9wqe`;
const FIATJAF = `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`;
// The cooperative followed as an intentic-network/4 author (network.backend.ts's peer): its author id (the hash of its
// inception) and the device key its phone signs with.
export const COOP_AUTHOR = `iasqwxbgsb57rdkrqpvs23cwhszo6ul2z2ytldph7jdplpndqfjen6`;
export const COOP_PHONE = `ikqn4lxas7cx4eygd5ufhiu4xkpzump2n7afzr2ortcrpltvmbh5i3`;
// The envelope the card below was read from, and where.
const COOP_ENVELOPE = `5d1c0e7a9b3f48e2a6c4d8b0f1e3a5c7d9b2f4e6a8c0d2b4f6e8a0c2d4b6f8e0`;
const COOP_HOLDER = `https://coop.energy.example/door/intentic.network/v4/`;
const ATLAS_KEY = `CQkF7gq2ZJ1t0uUm5n8s4yqk3Lr0X9p2Vd6Wb1Hc7Ae4Fg8Ij2Kl5Mn0Op3Qr6St9Uv2Wx5Yz8Ab1Cd4Ef7Gh0`;

const atprotoProof = (did: string, handle: string, status: `verified` | `pending`, at: number): Proof =>
    status === `pending`
        ? { status, scheme: `atproto-repo`, signer: did, binding: { kind: `handle`, value: handle, verified: false }, via: `public.api.bsky.app`, checks: [] }
        : {
              status,
              scheme: `atproto-repo`,
              signer: did,
              binding: { kind: `handle`, value: handle, verified: true },
              via: `puffball.us-east.host.bsky.network`,
              checks: [
                  { check: `content-hash`, ok: true, value: `bafyreihgr2ajvwypxglmiyfod6usopusgfm5sjjreu2mog5rw6jq6eyzfi` },
                  { check: `repo-inclusion`, ok: true, value: `3m4xkqv7ilc2u` },
                  { check: `signature`, ok: true, value: `zQ3shQo6TF2moaqMTrUZEM1jeuYRQXeHEx4evX9751y2qPqRA` },
                  { check: `handle`, ok: true, value: handle },
              ],
              checkedAt: at,
          };

// Bluesky posts: a repost with a picture, a link card, a quote not checked yet, covered media.
const posts = (now: number): Envelope[] => [
    {
        id: `n-repost`,
        sourceId: `s-bsky`,
        ago: 14 * MINUTE,
        record: record(`bluesky`, {
            "@type": `SocialMediaPosting`,
            headline: `Grid frequency held at 50.02 Hz`,
            text: `Grid frequency held at 50.02 Hz through tonight's evening peak, with 1.2 GW of batteries on the system for the first time. Data: https://grid-explorer.example/2026-12-01`,
            url: `https://bsky.app/profile/${GRID_DID}/post/3m4xgrid`,
            datePublished: iso(now, 14 * MINUTE),
            author: { "@type": `Person`, name: `Grid Explorer`, alternateName: `gridexplorer.bsky.social`, identifier: GRID_DID, image: face(190, `G`) },
            associatedMedia: [{ "@type": `ImageObject`, contentUrl: CHART, caption: `Line chart of grid frequency on 1 December, steady near 50 Hz`, width: 1200, height: 675 }],
        }),
        proof: atprotoProof(GRID_DID, `gridexplorer.bsky.social`, `verified`, now - 10 * MINUTE),
        original: { uri: `at://${GRID_DID}/app.bsky.feed.post/3m4xgrid`, cid: `bafyreihgr2ajvwypxglmiyfod6usopusgfm5sjjreu2mog5rw6jq6eyzfi`, did: GRID_DID, rev: `3m4xkqv7ilc2u`, car: `OqJlcm9vdHOB2CpYJQABcRIgxH0…(1 842 bytes)` },
        score: 88,
        labels: [`grid`, `storage`],
    },
    {
        id: `n-link-card`,
        sourceId: `s-bsky`,
        ago: 4 * HOUR,
        record: record(`bluesky`, {
            "@type": `SocialMediaPosting`,
            headline: `Grid operators can now publish`,
            text: `Grid operators can now publish their live data straight to the network, signed with their own keys. Here's how the first three did it:`,
            url: `https://bsky.app/profile/${BSKY_DID}/post/3m4xcard`,
            datePublished: iso(now, 4 * HOUR),
            author: { "@type": `Person`, name: `Bluesky`, alternateName: `bsky.app`, identifier: BSKY_DID, image: face(210, `B`) },
            sharedContent: { "@type": `WebPage`, headline: `Open grid data, signed at the source`, text: `Three operators, one format: how live grid data reaches anyone who asks, and why every reading carries its operator's signature.`, url: `https://blog.example/open-grid-data`, image: VOTE },
        }),
        proof: atprotoProof(BSKY_DID, `bsky.app`, `verified`, now - 3 * HOUR),
        original: { uri: `at://${BSKY_DID}/app.bsky.feed.post/3m4xcard`, cid: `bafyreif2…`, did: BSKY_DID, rev: `3m4xc0rd`, car: `OqJlcm9vdHOB…(2 106 bytes)` },
        score: 70,
        labels: [`grid`],
    },
    {
        id: `n-pending`,
        sourceId: `s-bsky`,
        ago: 7 * HOUR,
        record: record(`bluesky`, {
            "@type": `SocialMediaPosting`,
            headline: `Worth reading in full`,
            text: `Worth reading in full. The part about reading data straight from each operator's own repository is the future.`,
            url: `https://bsky.app/profile/${BSKY_DID}/post/3m4xquote`,
            datePublished: iso(now, 7 * HOUR),
            author: { "@type": `Person`, name: `Bluesky`, alternateName: `bsky.app`, identifier: BSKY_DID, image: face(210, `B`) },
            sharedContent: {
                "@type": `SocialMediaPosting`,
                text: `We now read every substation's telemetry from its own signed repository. No aggregator in between, nothing to trust but the keys.`,
                url: `https://bsky.app/profile/did:plc:ops/post/3m4ops`,
                author: { "@type": `Person`, name: `Grid Ops Coop`, alternateName: `gridops.coop`, identifier: `did:plc:ops`, image: face(140, `O`) },
                datePublished: iso(now, 9 * HOUR),
            },
        }),
        proof: atprotoProof(BSKY_DID, `bsky.app`, `pending`, now),
        original: { uri: `at://${BSKY_DID}/app.bsky.feed.post/3m4xquote`, cid: `bafyreic7…` },
        score: 66,
        labels: [],
    },
    {
        id: `n-sensitive`,
        sourceId: `s-bsky`,
        ago: 8 * HOUR,
        record: record(`bluesky`, {
            "@type": `SocialMediaPosting`,
            headline: `What a transformer fire looks like`,
            text: `What a transformer fire looks like from the control room. Nobody was hurt; the protection tripped in 80 ms.`,
            url: `https://bsky.app/profile/${GRID_DID}/post/3m4xfire`,
            datePublished: iso(now, 8 * HOUR),
            author: { "@type": `Person`, name: `Grid Explorer`, alternateName: `gridexplorer.bsky.social`, identifier: GRID_DID, image: face(190, `G`) },
            associatedMedia: [
                { "@type": `ImageObject`, contentUrl: HEAT, caption: `A transformer on fire at night`, width: 600, height: 600 },
                { "@type": `ImageObject`, contentUrl: PANEL, caption: `The control room's alarm panel`, width: 600, height: 600 },
            ],
            contentRating: `sensitive`,
        }),
        proof: atprotoProof(GRID_DID, `gridexplorer.bsky.social`, `verified`, now - 7 * HOUR),
        score: 52,
        labels: [`grid`],
    },
];

// Articles: a link post with its discussion, a signed article from a sandbox, unsigned RSS with and without a dek.
const articles = (now: number): Envelope[] => [
    {
        id: `n-lobsters`,
        sourceId: `s-lobsters`,
        ago: 40 * MINUTE,
        record: record(`rss`, {
            "@type": `Article`,
            headline: `Measuring battery degradation with nothing but open data`,
            url: `https://cells.example/posts/open-degradation/`,
            discussionUrl: `https://lobste.rs/s/x7k2pd/measuring_battery_degradation`,
            datePublished: iso(now, 40 * MINUTE),
            author: { "@type": `Person`, name: `cells.example by mkowal` },
            publisher: { "@type": `Organization`, name: `Lobsters`, url: `https://lobste.rs/` },
        }),
        proof: { status: `unsigned`, scheme: `https`, via: `lobste.rs`, checks: [] },
        score: 74,
        labels: [`data`, `storage`],
    },
    {
        id: `n-lab`,
        sourceId: `s-lab`,
        ago: 2 * HOUR,
        record: record(`intentic`, {
            "@type": `Article`,
            headline: `Grid storage pilot: week 12 measurements`,
            articleBody: LONG_BODY,
            datePublished: iso(now, 2 * HOUR),
            author: { "@type": `Organization`, name: `Acme Research lab` },
            image: [CONTAINERS],
        }),
        proof: {
            status: `verified`,
            scheme: `intentic-log`,
            signer: `isk1:3k2vqz7m5n4c8d6f2h9j3k5l7m9n2p4q6r8s2t4v6w8x2y4z6a8b`,
            binding: { kind: `sandbox`, value: `lab.acme-research.example`, verified: true, level: 3 },
            via: `lab.acme-research.example`,
            checks: [
                { check: `signature`, ok: true, value: `isk1:3k2vqz7m5n4c8d6f2h9j3k5l7m9n2p4q6r8s2t4v6w8x2y4z6a8b` },
                { check: `log-inclusion`, ok: true, value: `12` },
                { check: `witnesses`, ok: true, value: `2 of 2` },
            ],
            checkedAt: now - 6 * MINUTE,
        },
        original: { entry: { v: 1, seq: 11, publishedAt: iso(now, 2 * HOUR), record: { "@type": `Article`, headline: `Grid storage pilot: week 12 measurements` } }, sig: `ed25519+mldsa65:Q2h…`, fingerprint: `isk1:3k2vqz7m5n4c8d6f2h9j3k5l7m9n2p4q6r8s2t4v6w8x2y4z6a8b` },
        score: 92,
        summary: `The storage block returned 36.5 of 41 MWh (89%) through the first cold snap; raw one-second data is attached and signed.`,
        labels: [`energy`, `storage`],
    },
    {
        id: `n-energy`,
        sourceId: `s-energy`,
        ago: 5 * HOUR,
        record: record(`rss`, {
            "@type": `Article`,
            headline: `Capacity auctions, week 48: Poland clears at a record low`,
            articleBody: `This week's capacity auctions in Poland and Germany cleared far below last year's, as batteries bid in for the first time at scale. Poland's auction closed at 92 PLN per kW-year. Germany's pilot round, which is technology-neutral, was oversubscribed three times.`,
            url: `https://energy-weekly.example/48`,
            datePublished: iso(now, 5 * HOUR),
            author: { "@type": `Person`, name: `Maria Nowak` },
            publisher: { "@type": `Organization`, name: `Energy Weekly`, url: `https://energy-weekly.example/` },
            image: [HEAT],
        }),
        proof: { status: `unsigned`, scheme: `https`, via: `energy-weekly.example`, checks: [] },
        score: 78,
        summary: `Batteries bid into Polish and German capacity auctions at scale for the first time; Poland cleared at 92 PLN/kW-year.`,
        labels: [`energy`, `markets`],
    },
    {
        id: `n-letters`,
        sourceId: `s-energy`,
        ago: 9 * HOUR,
        record: record(`rss`, {
            "@type": `Article`,
            headline: `Letters: on heat pumps in old buildings`,
            url: `https://energy-weekly.example/letters`,
            datePublished: iso(now, 9 * HOUR),
            publisher: { "@type": `Organization`, name: `Energy Weekly`, url: `https://energy-weekly.example/` },
        }),
        proof: { status: `unsigned`, scheme: `https`, via: `energy-weekly.example`, checks: [] },
    },
];

// Signed elsewhere: a Nostr note bound to its NIP-05 domain, an Atlas signature that failed and an Atlas work that verified.
const works = (now: number): Envelope[] => [
    {
        id: `n-nostr`,
        sourceId: `s-nostr`,
        ago: 3 * HOUR,
        record: record(`nostr`, {
            "@type": `SocialMediaPosting`,
            headline: `relays that gossip are relays that survive`,
            text: `relays that gossip are relays that survive. the outbox model is in the NIPs now: https://github.com/nostr-protocol/nips/blob/master/65.md`,
            datePublished: iso(now, 3 * HOUR),
            author: { "@type": `Person`, name: `fiatjaf`, alternateName: `_@fiatjaf.com`, identifier: FIATJAF, image: face(275, `f`) },
        }),
        proof: {
            status: `verified`,
            scheme: `nostr-schnorr`,
            signer: FIATJAF,
            binding: { kind: `domain`, value: `fiatjaf.com`, verified: true },
            via: `relay.damus.io`,
            checks: [
                { check: `content-hash`, ok: true, value: `9f2c41d07e8b553f9a2c41d07e8b55e3b0c44298fc1c149afbf4c8996fb92427` },
                { check: `signature`, ok: true, value: FIATJAF },
                { check: `domain`, ok: true, value: `fiatjaf.com` },
            ],
            checkedAt: now - 3 * HOUR,
        },
        original: { id: `9f2c41d07e8b553f9a2c41d07e8b55e3b0c44298fc1c149afbf4c8996fb92427`, pubkey: FIATJAF, created_at: Math.floor((now - 3 * HOUR) / 1000), kind: 1, tags: [], content: `relays that gossip are relays that survive. …`, sig: `4b1d…` },
        score: 61,
        labels: [`nostr`],
    },
    {
        id: `n-failed`,
        sourceId: `s-atlas`,
        ago: 6 * HOUR,
        record: record(`atlas`, {
            "@type": `SocialMediaPosting`,
            headline: `Frequency event`,
            text: `Frequency event at 18:42: the grid dipped to 49.71 Hz for nine seconds. Every reserve held.`,
            datePublished: iso(now, 6 * HOUR),
            author: { "@type": `Person`, name: `Grid watch` },
        }),
        proof: {
            status: `failed`,
            scheme: `atlas-falcon1024`,
            signer: ATLAS_KEY,
            binding: { kind: `key`, value: ATLAS_KEY, verified: true },
            via: `registry.atlas.example`,
            checks: [
                { check: `content-hash`, ok: true, value: `blake3:7d1e…a04c` },
                { check: `signature`, ok: false, value: ATLAS_KEY },
            ],
            detail: `The Falcon-1024 signature does not verify against the key the envelope names.`,
            checkedAt: now - 6 * HOUR,
        },
        original: { signature: `Dz4…`, data: { "@type": `SocialMediaPosting`, text: `Frequency event at 18:42: …` }, author: { PublicKey: ATLAS_KEY } },
        score: 35,
        labels: [`grid`],
    },
    {
        id: `n-atlas`,
        sourceId: `s-atlas`,
        ago: 12 * HOUR,
        record: record(`atlas`, {
            "@type": `CreativeWork`,
            headline: `Dataset: Polish grid frequency, November 2026`,
            text: `One-second frequency readings from three substations, 2.6 million rows, CSV. Signed by the cooperative's registry key.`,
            datePublished: iso(now, 12 * HOUR),
            author: { "@type": `Organization`, name: `Heat cooperative` },
        }),
        proof: {
            status: `verified`,
            scheme: `atlas-falcon1024`,
            signer: ATLAS_KEY,
            binding: { kind: `key`, value: ATLAS_KEY, verified: true },
            via: `registry.atlas.example`,
            checks: [
                { check: `content-hash`, ok: true, value: `blake3:41c0…9e2b` },
                { check: `signature`, ok: true, value: ATLAS_KEY },
            ],
            checkedAt: now - 12 * HOUR,
        },
        original: { signature: `Ak9…`, data: { "@type": `CreativeWork`, name: `Dataset: Polish grid frequency, November 2026` }, author: { PublicKey: ATLAS_KEY } },
        score: 58,
        labels: [`data`],
    },
];

// A v4 author's envelope: signed by one of its device keys, that key checked against the author's key set; the original is
// the envelope itself, which "Verify again" checks against the key set as this sandbox holds it then.
const cooperative = (now: number): Envelope[] => {
    const text = `Members' battery pool passed 2 MWh this week. 41 homes now share their storage through the cooperative; the dispatch log is public.`;
    const posted = {
        "@context": `https://schema.org` as const,
        "@type": `SocialMediaPosting` as const,
        headline: `Members' battery pool passed 2 MWh this week`,
        text,
        datePublished: iso(now, 4 * HOUR),
    };
    return [
        {
            id: `n-coop`,
            sourceId: `s-coop`,
            ago: 4 * HOUR,
            record: {
                ...record(`3`, { ...posted, author: { "@type": `Person`, name: `Energy cooperative`, identifier: COOP_AUTHOR } }),
                isBasedOn: [`inp://${COOP_AUTHOR}/${COOP_ENVELOPE}`],
            },
            proof: {
                status: `verified`,
                scheme: `intentic-envelope`,
                signer: COOP_PHONE,
                binding: { kind: `key`, value: COOP_AUTHOR, verified: true },
                via: COOP_HOLDER,
                checks: [
                    { check: `signature`, ok: true, value: COOP_PHONE },
                    { check: `key-set`, ok: true, value: `2` },
                ],
                checkedAt: now - 4 * HOUR,
            },
            original: {
                head: { v: 4, author: COOP_AUTHOR, signer: COOP_PHONE, n: 11, at: iso(now, 4 * HOUR), body: `bea51d3b18c8796d600493f832af15a28c28a612ac1cc075b86c89c4a4c4fc6b` },
                sig: `hsig1:Zm9y…`,
                // The signed record carries its identifier, the rkey of its key; the feed's shape leaves it out.
                record: { ...posted, identifier: `3mc4k2pq7x2c` },
            },
            score: 74,
            labels: [`energy`, `storage`],
        },
    ];
};

// Older notes, enough of them that the feed reads in pages.
const notes = (now: number): Envelope[] => Array.from({ length: 28 }, (_, index): Envelope => ({
        id: `n-note-${index}`,
        sourceId: `s-energy`,
        ago: DAY + index * 5 * HOUR,
        record: record(`rss`, {
            "@type": `Article`,
            headline: `Daily grid note: ${[`wind`, `solar`, `imports`, `storage`][index % 4]} led the day`,
            articleBody: `A short note on yesterday's mix, prices and what to watch today.`,
            url: `https://energy-weekly.example/notes/${index}`,
            datePublished: iso(now, DAY + index * 5 * HOUR),
            publisher: { "@type": `Organization`, name: `Energy Weekly`, url: `https://energy-weekly.example/` },
        }),
        proof: { status: `unsigned`, scheme: `https`, via: `energy-weekly.example`, checks: [] },
    }));

const envelopes = (now: number): Envelope[] => [...posts(now), ...articles(now), ...works(now), ...cooperative(now), ...notes(now)];

export interface FeedEnvelope {
    readonly id: string;
    readonly sourceId: string;
    readonly nativeId: string;
    readonly nativeUrl?: string;
    readonly record: DemoRecord;
    readonly proof: Proof;
    readonly original?: unknown;
    readonly fetchedAt: number;
    readonly publishedAt: number;
    readonly score: number | null;
    readonly summary: string | null;
    readonly labels: readonly string[];
    readonly curatedAt: number | null;
}

// Every envelope as the backend's store answers it, with its original; feed pages leave the original out.
export const feedEnvelopes = (now: number): FeedEnvelope[] =>
    envelopes(now).map((entry) => ({
        id: entry.id,
        sourceId: entry.sourceId,
        nativeId: entry.id,
        record: entry.record,
        proof: entry.proof,
        original: entry.original,
        fetchedAt: now - entry.ago,
        publishedAt: now - entry.ago,
        score: entry.score ?? null,
        summary: entry.summary ?? null,
        labels: entry.labels ?? [],
        curatedAt: entry.score === undefined ? null : now - 10 * MINUTE,
    }));

export const FEED_IDS = envelopes(0).map((entry) => entry.id);

// A check run again: the one not checked yet turns verified, the rest keep their verdict with a fresh time.
export const verifiedAgain = (entry: FeedEnvelope, now: number): FeedEnvelope => {
    if (entry.proof.status !== `pending`) {
        return { ...entry, proof: { ...entry.proof, checkedAt: now } };
    }
    const did = entry.proof.signer ?? ``;
    return { ...entry, proof: atprotoProof(did, `bsky.app`, `verified`, now), original: { uri: `at://${did}/app.bsky.feed.post/3m4xquote`, cid: `bafyreic7…`, did, rev: `3m4xq9t`, car: `OqJlcm9vdHOB…(1 977 bytes)` } };
};
