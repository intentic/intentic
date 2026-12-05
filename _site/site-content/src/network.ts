// The words of /docs/network/: the intentic-network protocol, told in pictures (site/src/components/figures/
// NetworkFigure.astro draws every part). Short on purpose: each picture carries the idea, and these are its labels.
//
// THE SOURCE is the protocol's own page, _shared/network-protocol/README.md, and what one sandbox runs today is the
// "intentic-network/2 node" section of _extensions/network/README.md with its "Not built yet" list. Change a claim here
// only with those two in hand. The page keeps three states apart and every part says which one it is in: what a
// sandbox's node does today, what the protocol defines that nodes do not do yet, and the roadmap.

export type NetworkState = "today" | "protocol" | "planned";

/** The roadmap's layers, from the ground up; the figure places each one by this id. */
export type NetworkLayerId = "logs" | "identity" | "trust" | "postage" | "fairshares" | "loudness" | "governance";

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
export const NETWORK_SPEC_URL = "https://github.com/intentic/intentic/tree/main/_shared/network-protocol";

export const network = {
    lead: "intentic-network/2 is how sandboxes publish to each other without a central server. Every entry is signed, any record can be sealed to its recipients, and a record can be anything and point at anything.",

    hero: {
        label: "Two authors each keep a signed log of entries. Any node relays them. A reader checks every record against its author's signature, without trusting whoever served it.",
        authors: [
            { name: "Ada", address: "ada.example", entries: ["put SocialMediaPosting", "put Comment", "del LikeAction"] },
            { name: "Ben", address: "ben.example", entries: ["put Comment", "put LikeAction", "put Legislation"] },
        ],
        checkpoint: "signed checkpoint",
        relay: "Any node carries it",
        reader: "Any reader",
        checks: ["signature", "proof", "record"],
    },

    status: {
        title: "What runs today",
        line: "The protocol is ahead of the nodes. Every part of this page carries one of these marks.",
        label: "Three columns. Works today: signed logs, comments, likes, shares and follows, notify, refs, counts and search. Not in nodes yet: sealing, blobs, v2 posts, reading other logs, v2 witnesses. Planned: identity verification, allocated trust, postage, FairShares, loudness, governance.",
        columns: [
            {
                state: "today",
                items: [
                    "Signed logs and checkpoints",
                    "Comments, likes, shares, follows",
                    "Notify, and threads at the author",
                    "Refs, counts and search over what a node holds",
                    "Contacts and messages between sandboxes",
                ],
            },
            {
                state: "protocol",
                items: [
                    "Sealing and opening records (nodes already relay them)",
                    "Blobs",
                    "Posts and profiles on v2 (posts still use v1)",
                    "Reading other authors' logs",
                    "Witnesses for v2 checkpoints",
                ],
            },
            {
                state: "planned",
                items: ["Identity verification", "Allocated trust", "Postage", "FairShares", "Loudness", "Governance"],
            },
        ] satisfies readonly { state: NetworkState; items: readonly string[] }[],
    },

    signed: {
        title: "Every entry is signed",
        line: "An author's log is a list of put and del entries. One signature over the tree's root covers them all, and a short proof ties any one record to it.",
        tag: { state: "today" } satisfies NetworkTag,
        label: "Eight entries of Ada's log are the leaves of a hash tree. One signed checkpoint holds its root. Entry 2's inclusion proof is three hashes, enough to check it on its own.",
        logTitle: "Ada's log",
        entries: [
            { op: "put", type: "Person" },
            { op: "put", type: "SocialMediaPosting" },
            { op: "put", type: "Comment" },
            { op: "put", type: "LikeAction" },
            { op: "put", type: "Comment", note: "an edit" },
            { op: "del", type: "LikeAction" },
            { op: "put", type: "Legislation" },
            { op: "put", type: "VoteAction" },
        ] satisfies readonly { op: "put" | "del"; type: string; note?: string }[],
        /** The entry whose proof the drawing lights. */
        proven: 2,
        checkpoint: {
            title: "Checkpoint",
            origin: "ada.example/intentic.network/2",
            root: "q3Jv0pX…",
            published: "published 2026-12-04T10:12:00Z",
            signature: "one signature (hsig/1)",
        },
        proofTitle: "Inclusion proof for #2",
        proofLine: "three hashes; with the checkpoint, enough to check it alone",
        weigh: {
            title: "Why one signature",
            atlas: { name: "A signature on every like", note: "Atlas, under hsig/1" },
            proof: { name: "A proof for one record", note: "in a log of a million entries" },
            /** Bytes per signed envelope under hsig/1, as the protocol's comparison states it. */
            signatureBytes: 4700,
            /** An RFC 6962 inclusion proof adds one SHA-256 hash per doubling of the log. */
            hashBytes: 32,
            logSize: 1_000_000,
            shared: "plus one checkpoint signature the whole log shares",
        },
        caught: {
            title: "Rewritten history gets caught",
            grows: { name: "Checkpoint 8 → 12", verdict: "extends it" },
            forks: { name: "Checkpoint 8 → a rewrite", verdict: "two signed histories: kept as evidence" },
        },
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
            serve: "Any node may serve it",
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
            target: "inp://ada.example/12/9c4e…",
            line: "The reference is signed with the rest of the record.",
        },
        targets: {
            title: "A reference can name",
            rows: [
                { uri: "inp://ada.example", names: "an author" },
                { uri: "inp://ada.example/12/9c4e…", names: "one exact entry" },
                { uri: "inp://ada.example/Comment/3m2…", names: "a record, latest version" },
                { uri: "at://… + cid", names: "an ATProto record" },
                { uri: "nostr:…", names: "a Nostr event" },
                { uri: "https://…", names: "a web page" },
                { uri: "ni:///sha-256;…", names: "a blob" },
            ],
        },
        once: {
            title: "Likes and votes count once",
            line: "The key comes from the target, so a second like lands on the first and a changed vote replaces the old one.",
            target: "inp://ada.example/1/5b0d…",
            likes: ["Like", "Like again"],
            result: "one like",
        },
    },

    sealed: {
        title: "Sealed records",
        line: "A record can be encrypted to up to 64 recipients. Any node relays it. Only a recipient can open it.",
        tag: { state: "protocol", text: "Not in nodes yet: they relay sealed entries, but cannot seal or open one" } satisfies NetworkTag,
        label: "Ada seals a record: a fresh key encrypts it, and that key is wrapped once for Ben and once for Cleo. The sealed record sits in her public log, any node relays it, Ben and Cleo open it, everyone else sees ciphertext.",
        author: "Ada",
        steps: [
            { name: "Encrypt", line: "a fresh content key", how: "AES-256-GCM" },
            { name: "Wrap the key", line: "one slot per recipient", how: "hkem/1: X25519 + ML-KEM-1024" },
            { name: "Bind it", line: "to its author and key, so a copy elsewhere won't open" },
        ],
        recipients: ["Ben", "Cleo"],
        relay: "Any node relays it",
        opens: "opens it",
        others: "Everyone else",
        ciphertext: "ciphertext",
        hidden: {
            title: "Hidden",
            items: ["What it says", "Its type, filed under Sealed/<rkey>", "Who it is for, when slots carry no hint"],
        },
        public: {
            title: "Still public",
            items: ["That the author wrote something", "When", "How big", "To how many"],
        },
        groups: "More than 64? A group key is sealed to the members once, and records are sealed to the group.",
    },

    threads: {
        title: "Threads gather at the author",
        line: "A reply lives in its writer's log. A notify tells the post's author, whose node checks it before keeping anything, the way Webmention works.",
        tag: { state: "today" } satisfies NetworkTag,
        label: "Ben writes a comment in his own log and notifies Ada. Ada's node fetches the entry and its proof from Ben's log, checks them, and only then keeps it in the thread under her post.",
        steps: [
            { who: "ben", name: "Ben replies", line: "A Comment in his own log, pointing at Ada's post." },
            { who: "ben", name: "His node notifies Ada", line: "A hint, not trust, with a small proof of work.", code: "POST notify { from, seq, leaf }" },
            { who: "ada", name: "Ada's node checks", line: "Fetches entry and proof from Ben's own log. Checks the signature, the leaf, and the reference." },
            { who: "ada", name: "The thread is Ada's", line: "Her node holds it and can show it. No global index needed." },
        ] satisfies readonly { who: "ada" | "ben"; name: string; line: string; code?: string }[],
        refused: "A notify that does not verify, or names none of her records, leaves nothing behind.",
    },

    indexes: {
        title: "Indexes find and count",
        line: "An index gathers records across authors to find, count and search. It hands out bundles that verify, so it can leave things out but cannot invent them.",
        tag: { state: "today", text: "Today: each node's refs, counts and search over what it holds" } satisfies NetworkTag,
        tagLater: { state: "protocol", text: "Not yet: an index that reads other authors' logs" } satisfies NetworkTag,
        label: "Three authors' logs feed an index, which reads only the types it serves. It answers refs, counts and search with bundles. The reader checks each bundle against its author: one left out goes unseen, one invented fails.",
        authors: ["Ada", "Ben", "Cleo"],
        catalog: "reads the types it serves, from each author's catalog",
        index: "Index",
        doors: [
            { door: "refs", query: "?target=&rel=", gives: "records pointing at a target" },
            { door: "counts", query: "?target=", gives: "counts per relation" },
            { door: "search", query: "?q=&type=&lang=", gives: "records by words" },
        ],
        bundle: { title: "Each answer is a bundle", parts: ["entry", "inclusion proof", "signed checkpoint"] },
        verdicts: [
            { kind: "ok", name: "A real record", verdict: "verifies" },
            { kind: "missing", name: "One left out", verdict: "possible: the index's choice" },
            { kind: "forged", name: "One made up", verdict: "fails the check" },
        ] satisfies readonly { kind: "ok" | "missing" | "forged"; name: string; verdict: string }[],
        counts: "A count is the index's claim. Paging refs checks it.",
    },

    planes: {
        title: "Two ways to carry a sealed record",
        line: "A sealed record looks the same either way. The log plane keeps it where anyone can carry it; the direct plane hands it straight over.",
        label: "From Ada to Ben, two lanes. The log plane: in Ada's public log, carried by any node, fetched by Ben. The direct plane: straight to Ben's inbox.",
        from: "Ada",
        to: "Ben",
        lanes: [
            {
                id: "log",
                name: "Log plane",
                how: "In the author's public log, relayed and mirrored by any node, fetched by the recipient or pushed with notify.",
                uses: ["messages that outlive an offline recipient", "group posts", "private votes"],
                tag: { state: "protocol" },
            },
            {
                id: "direct",
                name: "Direct plane",
                how: "Point to point to the recipient's inbox, in today's s2s/2 envelope, sealed and signed the same way.",
                uses: ["contacts", "chat", "calls"],
                tag: { state: "today", text: "Works today, between sandboxes" },
            },
        ] satisfies readonly { id: "log" | "direct"; name: string; how: string; uses: readonly string[]; tag: NetworkTag }[],
        next: {
            tag: { state: "planned", text: "Next" } satisfies NetworkTag,
            line: "The identity document and the envelope move into the protocol, and a contact becomes an author both sides pinned.",
        },
    },

    origins: {
        title: "Where it comes from",
        line: "It keeps what held up in Atlas, ATProto and Certificate Transparency, and drops what each has had to pay for since.",
        label: "What the protocol takes from Atlas, from ATProto and from Certificate Transparency, and the four things it drops.",
        sources: [
            {
                id: "atlas",
                name: "Atlas",
                took: [
                    "schema.org as the vocabulary",
                    "records that verify away from their server",
                    "discovery by type, from each author's catalog",
                    "post-quantum signatures from the start",
                    "sealed records any node carries",
                    "any content",
                ],
                later: "allocated trust and FairShares, rethought",
            },
            {
                id: "atproto",
                name: "ATProto",
                took: [
                    "one ordered history per author",
                    "record keys, so records edit and delete",
                    "references that pin the exact version",
                    "an index that computes threads and counts",
                    "domain names bound to keys",
                ],
            },
            {
                id: "ct",
                name: "Certificate Transparency",
                took: ["an RFC 6962 tree", "rewrites caught from two checkpoints", "witnesses that co-sign"],
            },
        ] satisfies readonly { id: string; name: string; took: readonly string[]; later?: string }[],
        took: "Taken",
        later: "Later",
        dropped: {
            title: "Dropped",
            items: [
                { from: "Atlas", what: "links outside the signed record, which let a registry add or remove a reply" },
                { from: "Atlas", what: "a signature on every envelope, which with our post-quantum keys is 4.7 KB per like" },
                { from: "ATProto", what: "a relay that carries the whole network" },
                { from: "ATProto", what: "one directory for every identity" },
            ],
        },
    },

    roadmap: {
        title: "Roadmap",
        line: "None of this is built. Each layer is made of records in logs. Trust and rankings anyone can recompute; money, personhood and law sit on one consensus tier that witnesses certify and close once a day, with no blockchain.",
        tag: { state: "planned", text: "Planned: everything above the logs" } satisfies NetworkTag,
        label: "Layers from the bottom: logs, which work today; then identity verification, allocated trust, postage and FairShares, and on FairShares loudness and governance, all planned.",
        layers: [
            { id: "logs", name: "Logs", as: "signed and ordered", state: "today" },
            { id: "identity", name: "Identity verification", as: "a listed verifier attests a unique person, with no personal data", state: "planned" },
            { id: "trust", name: "Allocated trust", as: "TrustAllocation records, per topic", state: "planned" },
            { id: "postage", name: "Postage", as: "a price on notify, storage, indexing", state: "planned" },
            { id: "fairshares", name: "FairShares", as: "certified entries in each account's chain", state: "planned" },
            { id: "loudness", name: "Loudness", as: "public burns rank reach", state: "planned" },
            { id: "governance", name: "Governance", as: "Legislation + VoteAction", state: "planned" },
        ] satisfies readonly { id: NetworkLayerId; name: string; as: string; state: NetworkState }[],
        better: {
            title: "Doing better than Atlas",
            rows: [
                { layer: "Identity verification", line: "Which verifiers count is a law everyone shares. One person counts once, and the ledger holds no name, birth date or document." },
                { layer: "Allocated trust", line: "Any index computes it from public records, and its ranking can be inspected." },
                { layer: "Postage", line: "Priced by the sender's trust: proof of work for strangers, near free for trusted senders." },
                { layer: "FairShares", line: "Issued only to verified unique people, with decay, and spent only on burns until a law allows transfers. Atlas pays every key, so a thousand keys earn a thousand times." },
                { layer: "Loudness", line: "A burn destroys shares for reach: every promoted item shows who paid and how much, and everyone reads the same totals." },
                { layer: "Governance", line: "Rules are Legislation, votes are VoteAction: one verified person, one vote. A community that disagrees can fork to a new ledger." },
            ],
        },
        lattice: {
            title: "Double spending, caught without a blockchain",
            line: "Each account is its own chain. An entry counts once witnesses holding more than two thirds of the weight sign it, and none signs two entries at one place, so two histories can never both be certified. Once a day the witnesses agree on every balance.",
            label: "Three accounts, each its own chain of entries. One payer tries to spend the same balance twice: the second history finds no witness.",
            accounts: ["Ada", "Ben", "Cleo"],
            witnessed: "witnessed",
            refused: "no witness signs a second history",
        },
        open: "Still open: people without a sandbox, and the legal review that must clear before shares carry any value.",
    },
} as const;
