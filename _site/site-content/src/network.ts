// The words of /docs/network/: the intentic-network protocol, told in pictures (site/src/components/figures/network/
// draws them, one component a picture). Short on purpose: each picture carries the idea, and these are its labels.
//
// THE SOURCE is the protocol's own page, _shared/network-protocol/SPEC.md (intentic-network/4), and what one sandbox
// runs today is the network extension's README (_extensions/network) with its "Not built yet" list.
// Change a claim here only with those two in hand. The page keeps three states apart and every part says which one it
// is in: what a sandbox's node does today, what the protocol defines that nodes do not do yet, and the roadmap.

export type NetworkState = "today" | "protocol" | "planned";

/** The roadmap's layers, from the ground up; the figure places each one by this id. */
export type NetworkLayerId = "envelopes" | "roles" | "identity" | "witnessing" | "fairshares" | "ranking" | "governance";

/** A part's state, with what exactly is in it when a part spans two. */
export interface NetworkTag {
    readonly state: NetworkState;
    readonly text?: string;
}

export const networkStates = {
    today: { label: "Works today", sub: "in each sandbox's node" },
    protocol: { label: "Not in nodes yet", sub: "defined by the protocol" },
    planned: { label: "Planned", sub: "on the roadmap" },
} as const satisfies Record<NetworkState, { label: string; sub: string }>;

/** The spec's public home. The page links nowhere else into the code. */
export const NETWORK_SPEC_URL = "https://github.com/intentic/intentic/blob/main/_shared/network-protocol/SPEC.md";

/* Illustrative author ids, shortened. A real one is `ia` and 52 more characters of a-z2-7. */
const ADA = "ia5qmr…";
const BEN = "iab7wd…";

export const network = {
    lead: "intentic-network/4 is how sandboxes publish signed records to each other, with no central server. Each sandbox's network program is its node. Shelters and registries store the records. A guide here is a finder, not a page in these docs.",

    hero: {
        name: "Authors, their holders and any reader",
        label: "Ada's sandbox and phone each sign envelopes and number them with their own counts. Ben's sandbox does the same. Shelters and registries hold them. A reader checks each envelope against its author's key set, without trusting whoever served it.",
        authors: [
            {
                name: "Ada",
                id: `inp://${ADA}`,
                keys: "key set: 2 device keys",
                envelopes: [
                    { device: "sandbox", n: 41, type: "SocialMediaPosting" },
                    { device: "phone", n: 12, type: "Comment" },
                    { device: "sandbox", n: 42, type: "DeleteAction" },
                ],
            },
            {
                name: "Ben",
                id: `inp://${BEN}`,
                keys: "key set: 1 device key",
                envelopes: [
                    { device: "sandbox", n: 7, type: "Comment" },
                    { device: "sandbox", n: 8, type: "LikeAction" },
                    { device: "sandbox", n: 9, type: "Legislation" },
                ],
            },
        ] satisfies readonly {
            name: "Ada" | "Ben";
            id: string;
            keys: string;
            envelopes: readonly { device: string; n: number; type: string }[];
        }[],
        relay: "Shelters and registries hold them",
        holders: ["Shelter", "Registry", "Registry"],
        reader: "Any reader",
        checks: ["key set", "signature", "record"],
    },

    status: {
        title: "What runs today",
        line: "The protocol is ahead of the nodes. Every part of this page carries one of these marks.",
        label: "Three columns. Works today: envelopes and key sets that follow a rotation or a recovery, posts and reactions, delivery to the author's node or its shelter, refs, counts and search, following an author across its holders, shelters, registries and guides, ranking holders by coverage with spot checks, messages between sandboxes. Not in nodes yet: more device keys, sealing, blobs and labels. Planned: identity verification, witnessing, FairShares, ranking registries by burn, governance.",
        columns: [
            {
                state: "today",
                items: [
                    "Envelopes signed by the sandbox's key, and its key set through rotations and recovery",
                    "Posts, comments, likes, shares, follows",
                    "Replies delivered to the author's own node",
                    "Refs, counts and search over what a node holds",
                    "Following an author across its holders, gaps filled and shown",
                    "Shelters, registries and guides, each off until the owner turns it on",
                    "Ranking holders by coverage, with spot checks",
                    "Contacts and messages between sandboxes",
                ],
            },
            {
                state: "protocol",
                items: ["More device keys per author", "Sealing and opening records (nodes already relay them)", "Blobs and labels"],
            },
            {
                state: "planned",
                items: ["Identity verification", "Witnessing", "FairShares", "Ranking registries by burn", "Governance"],
            },
        ] satisfies readonly { state: NetworkState; items: readonly string[] }[],
    },

    identity: {
        title: "The inception names the author",
        line: "An author's id is the hash of its inception statement, the signed statement that creates it, and stays the same whatever keys come and go. Its key set holds signed statements with no order of their own. Together they form an authority tree. A key adds keys below itself and removes only itself and keys below it. The offline recovery key can remove any key. A host here is only an address where an author can be found, not a machine and not the app.",
        tag: { state: "today", text: "Works today: a sandbox's own key, its rotations, and a recovery by its recovery key" } satisfies NetworkTag,
        tagLater: { state: "protocol", text: "Not in nodes yet: more devices" } satisfies NetworkTag,
        label: "Ada's key set. The inception names her sandbox key, and the hash of that statement becomes her author id permanently. Her phone is added below the sandbox key, then removed at count 17. A handover brings in the rotated sandbox key at the old key's place. The statements may arrive in any order. Her name stays the same; the hosts that serve her are only locators.",
        author: "Ada",
        id: `inp://${ADA}`,
        idNote: "the hash of her inception statement, permanently",
        setTitle: "Ada's key set",
        statements: [
            { op: "inception", key: "sandbox key", by: "signed by itself" },
            { op: "add", key: "phone key", by: "added by the sandbox key, accepted by the phone key" },
            { op: "remove", key: "phone key", by: "signed by the sandbox key", bound: "keeps counts 1 to 17" },
            { op: "handover", key: "new sandbox key", by: "signed by the new key, with the old key's s2s vouch", bound: "takes the old key's place" },
        ] satisfies readonly { op: "inception" | "add" | "remove" | "handover"; key: string; by: string; bound?: string }[],
        inForce: { title: "In force now", keys: ["new sandbox key"] },
        locators: {
            title: "Where to find her",
            rows: ["ada.example", "her shelter", "any registry holding her"],
            line: "Locators, not identities: moving host changes none of this.",
        },
        cutoff: {
            title: "A removed key is cut off by count",
            key: "phone key",
            /** The removal's upTo: what the key signed at these counts stands. */
            upTo: 17,
            /** What the key had signed by the time a thief used it. */
            signed: 20,
            kept: "1 to 17 stand",
            void: "18 on are void",
            line: "A removed key keeps what it signed up to its count, and anything above is void, so a stolen key is cut off without a clock it could lie about.",
        },
        conflict: "A key removes only itself and keys below it. The recovery key can remove any. Two statements at one count are both void.",
    },

    envelope: {
        title: "Every envelope is signed on its own",
        line: "An envelope carries one schema.org record, including a DeleteAction, signed by one of the author's device keys. Anyone holding it and the author's key set can check it, with no checkpoint, no proof and no trust in whoever served it.",
        tag: { state: "today" } satisfies NetworkTag,
        label: "An envelope. Its head names the protocol version, the author, the device key that signed it, that key's count, the time and the record's hash. It names no operation and no record key. Then the signature, then the record. A reader checks that the signer was in force at that count, the signature, and that the record matches the hash, fits its type and derives its key.",
        head: {
            title: "head",
            seal: "signed by one device key",
            rows: [
                { field: "v", value: "4" },
                { field: "author", value: ADA, note: "who" },
                { field: "signer", value: "ikd2xa…", note: "which device key" },
                { field: "n", value: "42", note: "that key's count" },
                { field: "at", value: "2026-12-05T10:12:00.000Z", note: "orders versions" },
                { field: "body", note: "the record's hash" },
            ] satisfies readonly { field: string; value?: string; note?: string }[],
        },
        sig: { title: "sig", value: "hsig/1: Ed25519 + ML-DSA-87" },
        record: {
            title: "record",
            fields: {
                "@context": "https://schema.org",
                "@type": "SocialMediaPosting",
                identifier: "3m2k7xq4vb2aa",
                text: "First light on the ridge.",
            },
        },
        checks: {
            title: "A reader checks",
            items: [
                "The signer is in force at count 42, in Ada's key set",
                "The signature covers the head",
                "The record hashes to body, fits its type and derives its key",
            ],
        },
        id: "Its id is the hash of head and signature, the same wherever it is held.",
        weigh: {
            title: "What a like weighs",
            line: "A post-quantum signature on every envelope, a like included. That is the price of each envelope standing alone: a holder can keep part of an author and drop the rest.",
            record: "The like",
            head: "Its head",
            signature: "Its signature",
            signatureNote: "hsig/1",
            /** Bytes of an hsig/1 signature, as the protocol states it. */
            signatureBytes: 4691,
        },
        versions: {
            title: "One current version per record",
            line: "A record's key comes from its data. Signing the same identifier again creates a later version, and the later signed time wins. A DeleteAction at that key is the version that says there is no record. Holders drop deleted or replaced content and may keep a signed husk, so the count still answers.",
            rows: [
                { device: "phone", n: 12, at: "10:02", verdict: "older version" },
                { device: "sandbox", n: 43, at: "10:05", verdict: "current", current: true },
            ] satisfies readonly { device: string; n: number; at: string; verdict: string; current?: true }[],
        },
    },

    counts: {
        title: "Gaps show, and readers pick the fullest holder",
        line: "Each device key numbers its envelopes 1, 2, 3… on its own, so devices never coordinate. Registries may drop data. A count no holder has shown is a gap: a reason to ask another holder, never to refuse an envelope. Readers prefer the holders that cover the most.",
        tag: { state: "today", text: "Works today: gaps filled from other holders, duplicates flagged" } satisfies NetworkTag,
        tagLater: { state: "today", text: "Works today: ranking holders by coverage, spot checks" } satisfies NetworkTag,
        label: "Counts 1 to 12 of Ada's sandbox key at three holders. The shelter holds all twelve, registry A lacks 5 and 6, registry B stops at 8. Count 3's content was dropped, but its signed husk counts as held. Merged, a reader has every count. Ranked by coverage, the shelter comes first.",
        keyName: "Ada's sandbox key, counts 1 to 12",
        max: 12,
        husks: [3],
        holders: [
            { name: "Shelter", held: [[1, 12]] },
            {
                name: "Registry A",
                held: [
                    [1, 4],
                    [7, 12],
                ],
            },
            { name: "Registry B", held: [[1, 8]] },
        ] satisfies readonly { name: string; held: readonly (readonly [number, number])[] }[],
        merged: "Merged",
        mergedNote: "every count, from any holder",
        legend: { held: "held", gap: "gap", husk: "husk: content dropped, counted" },
        rank: { title: "Ranked by coverage", later: "A weight hook lets FairShares burn weigh coverage once the ledger is live." },
        notes: [
            "A holder's highest count is believed only once some holder has served the envelope at it, so nobody can make the rest look incomplete.",
            "A reader spot-checks counts a holder's signed catalog claims. One it cannot produce is a signed lie.",
            "Two envelopes at one count are both kept, and the key is flagged: an honest device never signs twice at a count.",
        ],
    },

    content: {
        title: "Any content",
        line: "A record is schema.org JSON-LD of any type, up to 64 KB. Anything bigger is a blob, named by the hash of its bytes.",
        tag: { state: "today", text: "Records: works today" } satisfies NetworkTag,
        blobTag: { state: "protocol", text: "Blobs: not in nodes yet" } satisfies NetworkTag,
        label: "Six records of different types, a post, a comment, a law, a dataset, a recipe and a type of one's own, and a record naming a 212 MB scan by the hash of its bytes.",
        records: [
            { type: "SocialMediaPosting", field: "text", value: "First light on the ridge." },
            { type: "Comment", field: "text", value: "Which ridge?" },
            { type: "Legislation", field: "name", value: "Parks bylaw §4" },
            { type: "Dataset", field: "name", value: "River levels 2026" },
            { type: "Recipe", field: "name", value: "Rye sourdough" },
            { type: "BirdSighting", field: "species", value: "Wallcreeper", own: true },
        ] satisfies readonly { type: string; field: string; value: string; own?: true }[],
        own: "a type of your own",
        open: "Rules only for the types the protocol relies on. Every other type is carried, verified and indexed the same way.",
        blob: {
            record: "MediaObject",
            file: "statute-scan.pdf",
            size: "212 MB",
            uri: "ni:///sha-256;Xr4u…",
            serve: "Any holder may serve it",
            check: "The reader hashes what arrives",
            private: "A private file is encrypted before it is hashed. Its key travels in a sealed record.",
        },
    },

    relations: {
        title: "Any relation",
        line: "A reference sits inside the signed record, so nobody can add or remove one later. Any property holding a reference is a relation, named <Type>.<property>.",
        tag: { state: "today" } satisfies NetworkTag,
        label: "Six records point at others: a comment replies, a like likes, a post quotes, a law amends a law, an article cites, a vote votes. Each relation is named by type and property.",
        rows: [
            { from: "Comment", property: "parentItem", to: "a post", means: "reply" },
            { from: "LikeAction", property: "object", to: "a post", means: "like", once: true },
            { from: "SocialMediaPosting", property: "sharedContent", to: "a post", means: "quote" },
            { from: "Legislation", property: "legislationChanges", to: "a law", means: "amendment" },
            { from: "ScholarlyArticle", property: "citation", to: "an article", means: "citation" },
            { from: "VoteAction", property: "object", to: "a bill", means: "vote", once: true },
        ] satisfies readonly { from: string; property: string; to: string; means: string; once?: true }[],
        open: "No list of names: a type the protocol has never heard of files its relations too.",
        sample: {
            title: "Inside the signed record",
            type: "Comment",
            text: "Which ridge?",
            target: `inp://${ADA}/SocialMediaPosting/3m2…`,
            line: "The reference is signed with the rest of the record.",
        },
        targets: {
            title: "A reference can name",
            rows: [
                { uri: `inp://${ADA}`, names: "an author" },
                { uri: `inp://${ADA}/9c4e…`, names: "one exact envelope" },
                { uri: `inp://${ADA}/Comment/3m2…`, names: "a record, latest version" },
                { uri: "at://… + cid", names: "an ATProto record" },
                { uri: "nostr:…", names: "a Nostr event" },
                { uri: "https://…", names: "a web page" },
                { uri: "ni:///sha-256;…", names: "a blob" },
            ],
        },
        once: {
            title: "Likes and votes count once",
            line: "The key comes from the target, so a second like lands on the first and a changed vote replaces the old one.",
            target: `inp://${ADA}/SocialMediaPosting/3m2…`,
            likes: ["Like", "Like again"],
            result: "one like",
        },
    },

    sealed: {
        title: "Sealed records",
        line: "A record can be encrypted to its recipients' devices. Any holder relays it. Only a recipient can open it.",
        tag: { state: "protocol", text: "Not in nodes yet: they relay sealed envelopes, but cannot seal or open one" } satisfies NetworkTag,
        label: "Ada seals a record: a fresh key encrypts it, and that key is wrapped once for each of Ben's two devices and once for Cleo's. The sealed envelope travels on its own lane, any holder relays it, Ben and Cleo open it, everyone else sees ciphertext.",
        author: "Ada",
        steps: [
            { name: "Encrypt", line: "a fresh content key", how: "AES-256-GCM" },
            { name: "Wrap the key", line: "one slot per recipient device, up to 64", how: "hkem/1: X25519 + ML-KEM-1024" },
            { name: "Bind it", line: "to its author and the sealed lane, so a copy elsewhere won't open" },
        ],
        slots: [
            { name: "Ben", device: "sandbox" },
            { name: "Ben", device: "phone" },
            { name: "Cleo", device: "sandbox" },
        ] satisfies readonly { name: "Ben" | "Cleo"; device: string }[],
        recipients: ["Ben", "Cleo"],
        relay: "Any holder relays it",
        opens: "opens it",
        others: "Everyone else",
        ciphertext: "ciphertext",
        hidden: {
            title: "Hidden",
            items: ["What it says", "Its type and record key", "Who it is for, when slots carry no hint"],
        },
        public: {
            title: "Still public",
            items: ["That the author wrote something", "When", "How big", "To how many"],
        },
        groups: "More than 64 devices? A group key is sealed to the members once, and records are sealed to the group.",
        lane: "Sealed envelopes ride a lane of their own, with their own count, so a private message leaves no gap in the public count. A removed key's sealed work is cut off by that count too.",
    },

    roles: {
        title: "Shelters, registries and guides",
        line: "Three jobs a node can do, and one node may do several. These are not agent roles. A guide answers with registries' own signed catalog pages, which a reader checks against each registry's key set, so a guide can leave a registry out but never speak for one.",
        tag: { state: "today", text: "Registry: each node, for the authors it follows" } satisfies NetworkTag,
        tagLater: { state: "today", text: "Shelters and guides: work today, off until the owner turns them on" } satisfies NetworkTag,
        label: "Three jobs. A shelter takes an author's own pushes and holds deliveries in its inbox. A registry pulls authors from shelters and other registries, indexes them and signs a catalog. A guide indexes those catalogs. A reader asks a guide, checks the signed pages it gets, and reads from the registry with the best coverage.",
        cards: [
            {
                id: "shelter",
                name: "Shelter",
                does: "An author's write target and inbox, listed in its profile. Its devices push to it; anyone may deliver to it.",
                doors: ["push", "deliver", "inbox"],
                tag: { state: "today" },
            },
            {
                id: "registry",
                name: "Registry",
                does: "Holds the authors and types it chooses, pulls them from shelters and other registries, indexes them, and signs a catalog of what it holds.",
                doors: ["heads", "envelopes", "stream", "index", "catalog"],
                tag: { state: "today", text: "Works today: each node, for the authors it chooses" },
            },
            {
                id: "guide",
                name: "Guide",
                does: "Indexes registries' signed catalogs, and answers who holds an author, a type or a word with those signed pages.",
                doors: ["guide/search", "guide/announce"],
                tag: { state: "today" },
            },
        ] satisfies readonly { id: "shelter" | "registry" | "guide"; name: string; does: string; doors: readonly string[]; tag: NetworkTag }[],
        ask: {
            title: "A reader looking for Ada",
            steps: [
                "asks a guide",
                "gets registries' own signed catalog pages",
                "checks each against that registry's key set",
                "reads from the best coverage, and spot-checks",
            ],
        },
    },

    threads: {
        title: "Replies reach the author",
        line: "A reply is an envelope its writer signs. It is delivered to the post's author, whose node checks it before keeping anything, the way Webmention works.",
        tag: { state: "today", text: "Works today: delivered to the author's own node" } satisfies NetworkTag,
        tagLater: { state: "today", text: "Works today: the inbox at a shelter" } satisfies NetworkTag,
        label: "Ben signs a comment on Ada's post and delivers it to Ada's inbox, or to her node. It is checked against Ben's key set before anything is kept, and the thread under her post is Ada's.",
        steps: [
            { who: "ben", name: "Ben replies", line: "A Comment in an envelope his own device signs, pointing at Ada's post." },
            {
                who: "ben",
                name: "It is delivered",
                line: "To Ada's inbox at her shelter, or to her node, with his key set and a small proof of work.",
                code: "POST deliver { to, envelope, statements, pow }",
            },
            { who: "ada", name: "It is checked", line: "Against Ben's key set: the signer, the signature, and a reference to one of Ada's records." },
            { who: "ada", name: "The thread is Ada's", line: "Her node holds it and can show it. No global index needed." },
        ] satisfies readonly { who: "ada" | "ben"; name: string; line: string; code?: string }[],
        checks: ["key set", "signature", "reference"],
        refused: "A delivery that does not verify, or names none of her records, leaves nothing behind.",
    },

    indexes: {
        title: "Indexes find and count",
        line: "An index gathers envelopes across authors to find, count and search. Every answer is a list of envelopes, each checked against its own author's key set, so an index can leave things out but cannot invent them.",
        tag: { state: "today", text: "Works today: each node, over every author it holds" } satisfies NetworkTag,
        label: "Three authors' envelopes feed an index. It answers refs, counts and search with envelopes. The reader checks each against its author's key set: one left out goes unseen, one invented fails.",
        authors: ["Ada", "Ben", "Cleo"],
        catalog: "holds the authors and types it chooses",
        index: "Index",
        doors: [
            { door: "refs", query: "?target=&rel=", gives: "records pointing at a target" },
            { door: "counts", query: "?target=", gives: "counts per relation" },
            { door: "search", query: "?q=&type=&lang=", gives: "records by words" },
        ],
        answer: { title: "Each item is an envelope", parts: ["head", "signature", "record"], line: "no proof beside it" },
        verdicts: [
            { kind: "ok", name: "A real record", verdict: "verifies" },
            { kind: "missing", name: "One left out", verdict: "possible: the index's choice" },
            { kind: "forged", name: "One made up", verdict: "fails the check" },
        ] satisfies readonly { kind: "ok" | "missing" | "forged"; name: string; verdict: string }[],
        counts: "A count is the index's claim. Paging refs checks it.",
    },

    planes: {
        title: "Three ways to carry a sealed record",
        line: "A sealed record looks the same any way it travels. The public plane keeps it where any holder can carry it, the inbox holds it for one author, and the direct plane hands it straight over.",
        label: "From Ada to Ben, three lanes. Public: pushed to Ada's shelter, held by registries, fetched by Ben. Inbox: delivered to Ben's shelter and held until he takes it. Direct: straight to Ben's sandbox.",
        from: "Ada",
        to: "Ben",
        lanes: [
            {
                id: "public",
                name: "Public",
                how: "In envelopes pushed to the author's shelter and held by registries, on the sealed lane.",
                uses: ["group posts", "private votes", "what must outlive an offline recipient"],
                tag: { state: "protocol" },
            },
            {
                id: "inbox",
                name: "Inbox",
                how: "Delivered to the recipient's shelter, and held there until the recipient acknowledges it.",
                uses: ["replies", "messages meant for one author"],
                tag: { state: "protocol" },
            },
            {
                id: "direct",
                name: "Direct",
                how: "Today's s2s/2 messages between sandboxes, outside this protocol, so not even a count shows.",
                uses: ["contacts", "chat", "calls"],
                tag: { state: "today", text: "Works today, between sandboxes" },
            },
        ] satisfies readonly { id: "public" | "inbox" | "direct"; name: string; how: string; uses: readonly string[]; tag: NetworkTag }[],
    },

    origins: {
        title: "Where it comes from",
        line: "It keeps what held up in Atlas, in ATProto and in its own earlier versions, and drops what each has had to pay for since.",
        label: "What the protocol takes from Atlas, from ATProto and from intentic-network/1 and /2, and the six things it drops.",
        sources: [
            {
                id: "atlas",
                name: "Atlas",
                took: [
                    "schema.org as the vocabulary",
                    "envelopes that verify away from their server",
                    "shelters, registries and guides",
                    "post-quantum signatures from the start",
                    "sealed records any holder carries",
                    "any content",
                ],
                later: "ranking registries by burn, and FairShares",
            },
            {
                id: "atproto",
                name: "ATProto",
                took: [
                    "record keys, so records edit and delete",
                    "references that pin the exact version",
                    "an index that computes threads and counts",
                    "moving host without changing who you are",
                ],
            },
            {
                id: "earlier",
                name: "intentic-network/1 and /2",
                took: ["records of any type, and open relations", "references inside the signed record", "sealed records bound to their place"],
                later: "the strict log's checkpoints and witnesses, parked with the ledger",
            },
        ] satisfies readonly { id: string; name: string; took: readonly string[]; later?: string }[],
        took: "Taken",
        later: "Later",
        name: "intentic-network/4",
        dropped: {
            title: "Dropped",
            items: [
                { from: "Atlas", what: "links outside the signed record, which let a registry add or remove a reply" },
                { from: "Atlas", what: "guides trusted on their word, which could steer every pull" },
                { from: "Atlas", what: "bridges that re-sign what they import as their own" },
                { from: "ATProto", what: "a relay that carries the whole network" },
                { from: "ATProto", what: "one directory for every identity" },
                { from: "v2", what: "one signed log per author, which two devices writing at once would fork" },
            ],
        },
    },

    roadmap: {
        title: "Roadmap",
        line: "Registries come first, then identity verification, then witnessing and FairShares. Money, personhood and law wait for one consensus tier that witnesses certify, with no blockchain: specified, and parked until identity verification is done.",
        tag: { state: "planned", text: "Parked: the ledger, witnessing, FairShares, identity verification" } satisfies NetworkTag,
        axis: "builds on",
        label: "Layers from the bottom: envelopes and key sets, and on them shelters, registries and guides, which work today; then identity verification, witnessing, and on it FairShares, ranking by burn and governance, all planned.",
        layers: [
            { id: "envelopes", name: "Envelopes and key sets", as: "signed one by one, checked with the key set", state: "today" },
            { id: "roles", name: "Shelters, registries, guides", as: "hold, sync, index and find", state: "today" },
            {
                id: "identity",
                name: "Identity verification",
                as: "a listed verifier attests one unique person, with no personal data",
                state: "planned",
            },
            { id: "witnessing", name: "Witnessing", as: "registries certify each account's entries, so none has two histories", state: "planned" },
            { id: "fairshares", name: "FairShares", as: "issued to verified people, spent on burns", state: "planned" },
            { id: "ranking", name: "Ranking by burn", as: "registries ranked by the burns they carry", state: "planned" },
            { id: "governance", name: "Governance", as: "Legislation + VoteAction", state: "planned" },
        ] satisfies readonly { id: NetworkLayerId; name: string; as: string; state: NetworkState }[],
        better: {
            title: "Doing better than Atlas",
            rows: [
                {
                    layer: "Identity verification",
                    line: "Which verifiers count is a law everyone shares. One person counts once, and the ledger holds no name, birth date or document.",
                },
                {
                    layer: "Witnessing",
                    line: "Registries weighted by the burns they received certify each account's entries one by one. More than two thirds of the weight must sign, and none signs two entries at one place.",
                },
                {
                    layer: "FairShares",
                    line: "Issued only to verified unique people, with decay, and spent only on burns until a law allows transfers. Atlas pays every key, so a thousand keys earn a thousand times.",
                },
                {
                    layer: "Ranking by burn",
                    line: "Everyone reads the same burn totals from one agreed state. Atlas let each guide measure burns from its own view.",
                },
                {
                    layer: "Governance",
                    line: "Rules are Legislation, votes are VoteAction: one verified person, one vote. A community that disagrees can fork to a new ledger.",
                },
            ],
        },
        lattice: {
            title: "Double spending, caught without a blockchain",
            line: "Each account is its own chain. An entry counts once witnesses holding more than two thirds of the weight sign it, and none signs two entries at one place, so two histories can never both be certified. Once a day the witnesses agree on every balance.",
            label: "Three accounts, each its own chain of entries. One payer tries to spend the same balance twice: the second history finds no witness.",
            accounts: ["Ada", "Ben", "Cleo"],
            witnessed: "witnessed",
            refused: "no witness signs a second history",
            /** Entries each account has signed and had witnessed, before the payer's last one forks. */
            entries: 4,
        },
        open: "Still open: people without a sandbox, and the legal review that must clear before shares carry any value.",
    },
} as const;
