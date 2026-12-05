# Network

Read, verify and curate RSS, Bluesky, Nostr and Atlas records in one feed, publish this sandbox's own records in a signed, verifiable log, and follow other sandboxes' logs with witnesses that catch a rewritten history.

```mermaid
flowchart LR
    sources["RSS / Atom / JSON Feed<br/>Bluesky / Nostr / Atlas"] --> bridges["bounded fetch<br/>parse and verify"]
    bridges --> records["envelopes<br/>schema.org record, proof, signed original"]
    records --> sqlite[("SQLite + full text search")]
    sqlite --> feed["Network feed"]
    sqlite --> tools["agent tools<br/>untrusted content fence"]
    tools --> curator["curator model role"]
    curator -->|"score / summary / labels"| sqlite
```

Two views over one backend (extension API 2.59.0): **Feed**, a tile on the rail (`/ext/network`), is the feed and nothing
else; **Network**, a section of the sandbox's Settings (`settings/network`), holds what it reads (Sources, with the Nostr
relays), the sandboxes it follows (Peers), this sandbox's own log (Published) and the curator's rules (Curation).
The tab is in the address (`?section=peers`; Sources, the default, leaves it bare).

When a source can't be read, the Feed names it (or counts several) with why in a sentence,
and its "See why" opens the Sources tab, which leads with a **Can't be read** group. Each entry there says what happened
and what to do (`diagnosis.ts` sorts the read's own error into gone, refused, busy, down, unreachable, address, too big,
relays or unknown), then the address, the raw error, how many reads failed in a row and when it is tried again, with
Try again (bright when waiting is the fix), Turn off and Remove beside it.

The Feed (`src/feed/`) is one reading column of rows, a hairline between each, beside an index:
- **Index.** Everything, Posts, Articles and Signed; each source with its face, its count and a red point when it
  cannot be read; the curator's topics. On a phone it is a picker.
- **Above the column.** For you (the curator's best first) or Latest, and a search over the store (`/` reaches it).
  The order, the scope and the search live in the address (`?order=`, `?scope=`, `?q=`).
- **Every row has one shell** (`EnvelopeCard.vue`), drawn as X or Reddit draw a post: no surface of its own, a hairline
  between it and the next, and the app's row wash (`ui-row-select`) under the pointer. Separate cards spent a gap, a padded
  surface and a rounded edge on every item, and boxed what a post quotes inside the card. The sender's face stands in a
  column on the left, so the faces run down the edge and each one starts a new sender. Beside it: who reposted it (its
  glyph in the faces' column), one line of who and when (name and proof seal, then their handle, verified domain, the
  key's own name or the publication, and the time) with one ⋯ at its end holding the row's presses (a menu, a sheet on a
  phone), and the body under that line. A row whose signature failed is headed in red, inside that row.
- **Faces and names come from keys** (`@intentic/sandbox-contract/ids/key-face`): a signed
  record wears the face drawn from its signing key's hash, never the profile picture it claims, so two names claimed by
  one key wear one face. A key with no name, or one shown beside a claimed name, is called by three words from the same
  hash ("Totally implicit wildfowl"), never by a slice of its base64. An unsigned article's byline gets a face drawn for
  that person within that source, with the publication's logo on its corner; a publication with no byline wears its logo, or a face drawn for it. An
  Atlas key is hashed as Atlas hashes it (BLAKE3 of its bytes), so its name matches Atlas's own. The face is a Cameo
  portrait, Intentic's own hand-drawn layers (`_shared/sandbox-contract/art/key-portraits`) that the hash picks a hair,
  face, eyes, brows, nose, mouth, clothing and colours from. Faces are inline SVG: drawing one fetches nothing. The editor's Messages draws a
  sandbox from its fingerprint with the same code, so a sandbox in the feed and the same sandbox as a contact wear one
  face.
- **A run of one sender folds.** Past its first two rows, a run of one key (or one source's byline) becomes a row of
  its own, "18 more from Energy Weekly", that opens it in place; a source picked in the index never folds.
- **The body is chosen by the record's `@type`** (`variants.ts`, the pattern of Atlas's envelope view variants):
  - a post shows its words with their links, its pictures and video stills (sensitive media covered), and the link
    card or post it shares;
  - an article shows its headline, the curator's summary (marked ✦) or its own opening, its picture, its site and a
    Discussion link, with "Read here" for a body the feed carried whole;
  - anything else shows its name, words and pictures.
- **The envelope panel** (the seal, or ⋯ › Envelope) shows the verdict beside the row's face, each check with its
  result, the facts (hash, signer, a Nostr key as its npub, scheme, what binds the name, who relayed it, when), the signed
  original and the normalized record, and "Verify again".
- **Reading.** Pages load as the reader scrolls. What a poll brings is counted in a pill at the top instead of moving
  the list, and j and k move between rows.
- **Pictures** load straight from their https hosts, with no referrer, which tells those hosts the reader's address as
  opening the original would.

The words of a key's name are Atlas's own dictionaries (sandbox-contract's `ids/key-face-words.ts`), in Atlas's order.

A new store starts with nine starter sources (`src/server/starter.ts`): Hacker News, Lobsters, Simon Willison, GitHub
Blog, Ars Technica and Hugging Face over RSS, `bsky.app` and `atproto.com` on Bluesky, and fiatjaf on Nostr, all public
and read without signing in. They are seeded once (the `starter-seeded` flag): a starter the owner removes stays
removed, a store that already had sources keeps exactly those, and the Sources tab offers the starters again only when
no source is left. Hacker News is read from its own feed, `news.ycombinator.com/rss`; a store seeded before
2026-12-03 read it from hnrss.org, which refused about every other connection, and is moved once (the
`starter-hn-moved` flag) to the same source at the new address. Opening the feed reads whatever sources are due by their poll interval, in the background, and the
feed says it is reading until the first items land. To read while nobody looks, enable **Read Network sources** in
Automations. It checks every five minutes; each source's poll interval and exponential backoff decide when it is due.
Curation starts only when requested from the feed, or after a scheduled read with `autoCurate` on.

## The envelope

Every item, whatever its source, is one shape (`src/server/records.ts`, `ItemSchema` in `src/wire.ts`):
`{ id, sourceId, nativeId, nativeUrl?, record, proof, original?, fetchedAt, publishedAt, score, summary, labels,
curatedAt }`. The id is SHA-256 of the source id and native id.

- **`record`** is what it says, normalized to schema.org JSON-LD.
  - `@context` is `https://schema.org`; `@type` is `SocialMediaPosting`, `Article`, `BlogPosting`, `Comment` or
    `CreativeWork`.
  - Required: a `headline`, `sdPublisher: { "@type": "SoftwareApplication", "name": "intentic.network/<bridge>" }`, and
    `isBasedOn` (the source address and native identifier).
  - Optional: `text` or `articleBody`, an HTTP(S) `url`, UTC ISO `datePublished`, `author` (`Person` or `Organization`:
    `name`, and optionally `url`, `identifier`, `alternateName` for the handle, `image` for the avatar), `publisher` (a
    feed's channel: `name`, `url`, `logo`), `inLanguage`, `discussionUrl` (a Lobsters or Hacker News thread),
    `associatedMedia` (up to ten `ImageObject`/`VideoObject` with `contentUrl`, `thumbnailUrl`, `caption`, `width`,
    `height`), `sharedContent` (the `WebPage` a post links with its preview, or the `SocialMediaPosting` it quotes) and
    `contentRating: "sensitive"`.
  - `keywords` and `image` are bounded arrays, empty by default. `associatedMedia` has no default, because a default
    would add a key to log entries signed before it existed and break their signatures.
- **`proof`** is what was checked:
  - `status`: `verified`, `failed`, `pending` (signed, not checked yet) or `unsigned`.
  - `scheme`: `nostr-schnorr`, `atlas-falcon1024`, `atproto-repo`, `intentic-log`, or `https` for no signature at all.
  - `signer`: the key, DID or fingerprint that signed.
  - `binding`: what ties the signer to the name on the card, as `{ kind: key | domain | handle | sandbox, value,
    verified, level? }`.
  - `via`: who relayed it.
  - `checks`: one entry per step, each `content-hash`, `signature`, `repo-inclusion`, `log-inclusion`, `witnesses`,
    `handle` or `domain`, with `ok` and the value it was about. The view words each step itself.
  - `detail` and `checkedAt`.
- **`original`** is the source's own payload as it arrived: the Nostr event, the Atlas envelope, the ATProto record's
  repository proof (`{ uri, cid, did, rev, car }`), the sandbox's signed log entry. RSS has none. "Verify again" and
  `reverify` run the check once more on it, so a record can be checked by anyone who holds it, not only when it was
  read.

Normalization changes the representation; it never creates a signature over the normalized record, and this sandbox
signs nothing it reads. An author's display name is a claim even when the signing key verifies: only a verified
binding (a NIP-05 domain, an ATProto handle that points back, a followed sandbox's domain) puts a name to a key.

## Bridges and trust

| Bridge | What is read | What is verified | What binds the name |
| --- | --- | --- | --- |
| RSS | RSS 2.0, Atom, JSON Feed: the channel as publisher, `<comments>` as the discussion, `media:*`, enclosures and the first `<img>` as pictures | HTTPS transport only; records are unsigned | Nothing beyond the site |
| Bluesky | Public AppView author feed, without login: posts and reposts with avatars, handles, pictures (alt text, shape), video stills, link cards, quoted posts, self-labels; no replies | Each post against its author's signed repository (`src/server/verify/atproto.ts`, below) | The handle, when the DID document names it and the handle points back (DNS TXT or `/.well-known/atproto-did`) |
| Nostr | NIP-01 kinds 1 and 30023 from configured relays, with picture links as media and NIP-36 content warnings | Serialized event SHA-256 id and BIP-340 Schnorr signature | The key the source follows; a domain once the signed kind-0 profile's NIP-05 name checks out |
| Atlas | Registry `/envelopes/type/<SchemaType>` | Canonical envelope BLAKE3 hash and Falcon-1024 signature | The key itself; the name is the author's own claim inside the signed data |

All network text remains untrusted, including signed text. Tools fence the whole answer with a fresh random marker, and
give each item's proof in words. The view renders text, links only http(s) addresses, and opens only HTTP(S) original
URLs. Script/style contents and HTML tags are removed before
storage. Polling caps responses, entries, redirects, source count and relay traffic, with deadlines and a per-host gap.
HTTP polls retain ETag and Last-Modified validators; 304 keeps the stored items.

2026-11-28: Atlas interoperability follows the [published protocol documentation](https://atlas-protocol.com/),
without a live implementation to compare. The bridge isolates the ambiguous content hash in `contentCid`: CIDv1,
raw codec, SHA2-256 of stable JSON, lowercase base32 multibase. The envelope hashes stable JSON of
`{ author: { PublicKey }, contentHash, data, encryptedData: null, encryptionNonce: null, expiresAt: null,
kemCiphertext: null, recipientHash: null }`, and verifies detached `falcon1024` against those BLAKE3 bytes.
Tests use locally generated signatures with the pinned libraries. They prove internal consistency, not wire
compatibility with Atlas. Encrypted envelopes are unsupported.

## Checking signatures (`src/server/verify/`)

A Bluesky post arrives `pending`: the AppView's word only. After each read of a Bluesky source and the retention prune,
up to 25 of its pending posts, newest first, are checked against their authors' repositories within the poll's deadline
and at most 90 seconds; the rest wait for the next read. "Verify again" (`POST /items/<id>/verify`) checks a post never
checked the same way, and runs any other item's checks again on its stored original; a check the network kept from
running leaves a proof already settled as it was.

- **Per post.** The DID document (`https://plc.directory/<did>`, or `https://<host>/.well-known/did.json` for a
  `did:web`; at most 64 KB; kept an hour). The record's proof from the PDS the document names
  (`com.atproto.sync.getRecord`, a CAR of at most 1 MB and 512 blocks, every block hashed against its CID). Then, with
  no network: the commit's ECDSA signature (secp256k1 or P-256, low-S only) by the document's `#atproto` key over its
  canonical DAG-CBOR without `sig`; the commit naming this DID; the Merkle Search Tree from the commit to
  `<collection>/<rkey>`; the CID found there equal to the AppView's; the record's own block in the proof; and the card
  equal to that signed record (below). The handle is checked both ways: the document's `alsoKnownAs`, then
  `_atproto.<handle>` TXT or `https://<handle>/.well-known/atproto-did` (kept a day). What the item keeps as its original
  is the proof alone, a CAR of the commit, the tree nodes on the record's path and the record, not all the PDS sent.
- **The card against the signed record** (`src/server/verify/bluesky-copy.ts`). The card is drawn from the AppView's
  copy, so the repository check alone would prove only that a post with that uri and CID exists. The copy must also say
  what the author signed, compared through the bridge's own normalization: the author's DID; the words, with link facets
  written out, and the time; each picture, by the blob CID in its AppView address, and its alt text (a video by the CID
  in its still's address); a link card's address, title, description and picture; and which post is quoted. Any
  difference fails the proof, with `content-hash` not ok and the parts named ("the AppView's copy differs from the
  author's signed record: text"). The signature does not cover the display name and avatar, which come from the
  author's profile, signed apart and not checked here, nor the quoted post's own words.
- **Per Nostr source read.** The key's newest kind-0 profile from the configured relays (at most four events from
  each, signature checked), and its NIP-05 name at `https://<domain>/.well-known/nostr.json?name=<local>` (at most
  256 KB, no redirect followed); kept a day, and when no relay answers, the last profile kept stands (the store keeps it a
  week). Before the read's items are stored, the profile names their author (`display_name`, else `name`) and gives the
  picture. When the domain maps the NIP-05 name back to the key, the name becomes `alternateName` (a root name
  `_@domain` reads as the domain) and the binding is that domain, with a `domain` check; otherwise the name is left out
  and the binding stays the key. The picture becomes the source's face.
- **What fails how.** `failed` means a check did not pass: a signature that does not verify (or a high-S one), a commit
  naming another account, a proof missing a tree block, a CID other than the AppView's or a record the PDS no longer
  has ("changed or deleted since it was read"), a CAR that is malformed or over 1 MB, a DID that is unknown or
  deactivated, a document with no `#atproto` key or PDS, or a card that differs from the signed record. Checked again
  later, a commit signed by a key the DID document no longer lists fails as "rotated since this was read". `pending`
  means the network kept it from being checked: the DID document or the PDS unreachable or answering an error, or a 200
  that is not what was asked for (a DID answer that is not JSON, a getRecord answer that is not a CAR, as a proxy or a
  captive portal serves). The post says why and is tried again on the next read. A handle that does not point back leaves the record verified and its binding only claimed. No check
  fails a source's read or leaves an error on the source.
- **Only public hosts.** Every address read here comes out of network data, so each goes through the public-host
  guard (`src/net/public.ts`): https, public addresses only, checked again at the connect; no redirect; 15 seconds, and
  5 for each name lookup; a second between two reads of one host. That gap sets the pace: 25 posts on one PDS take
  about 25 seconds.
- **Kept identities.** DID documents, handle answers and profiles live in the store's `identities` table, and the
  store's prune removes them past the time each kind is kept: an hour, a day, a week.
- **What it tells others.** Checking a post asks its author's PDS for that record, so each PDS learns which of its
  posts this sandbox read. That is the price of not trusting the AppView.

2026-12-01: one cold check of a bsky.app post took 0.85 s (DID document 0.4 s, getRecord 0.4 s, the offline steps
17 ms). The suites check generated repositories (both curves, each kind of tampering, each kind of embed) and records
fetched once from the live network and saved: three bsky.app posts (a quote, pictures, a video) with their AppView
copies, CARs and DID document, and fiatjaf's kind-0 event with the `nostr.json` its domain serves.

## Storage and controls

`network.sqlite` lives under `api.stateDir`. Migration 1 creates `sources`, `items`, and, where SQLite supplies
FTS5, `item_search` with insert/update/delete triggers; migration 4 creates `flags`, what the store did once (seeding
the starters); migration 5 adds `items.proof` (backfilled from the old `verification`, `verifiedBy` and `signingKey`,
which every write now derives from the proof as a coarse index for the Signed scope), `items.original`, `sources.icon`
(the face the poller last saw: a channel logo, an account's avatar, a profile picture), an `identities` table (DID
documents, Nostr profiles, handle and NIP-05 checks, each with when it was fetched) and one index per feed order
(`src/server/feed-query.ts` holds the feed's SQL and cursor). Search falls back to escaped LIKE if FTS5 is unavailable.
Migrations use `PRAGMA user_version` and transactions; a newer database is refused. Retention removes items by age
and then count. Removing a source removes its items. Refetched unchanged items retain curation; changed records clear it, and a changed proof alone keeps it. A stored
proof is never turned back into `pending` by a later read of the same record. Records gained fields on 2026-12-01, so
the first read after that upgrade counts every item still in a feed as changed and clears its curation once.

Settings are `curationRules`, `pollMinutes` (5–1440), `retentionDays` (1–3650), `maxItems` (100–100000),
`nostrRelays` (up to eight `wss://` addresses), `autoCurate` (start a curator run after a scheduled read that brought
new items; off by default) and `curateBatches` (1–20 rounds of 50 items per run). Settings are stored by the extension
host; the Settings section's Curation tab edits the rules and the switch, and its Sources tab the relays.

Tools: `network_search` (`query`, `type`, `source`, `since`, `limit`, `uncurated`), `network_feed` (`limit`, ordered
by score then recency), `network_item` (`id`), `network_sources` (`action`: list/add/remove/enable, with source
fields or `id`/`enabled`), and `network_curate` (`items`: up to 50 id/score/summary/labels entries). Uncurated
records remain visible. The curator is one agent run as the `network-curator` model role, in an isolated worktree and
marked as carrying outside words: it reads with `network_search` and writes with `network_curate` by the owner's rules
(`src/server/curator.ts`). A press of Curate starts it as whoever pressed; a scheduled read starts it only with
`autoCurate` on, and one run at a time.

The views' doors under `/x/<id>`: `GET /snapshot` for anyone who reaches a view (sources, settings, the counts of each
scope of the feed's index; it also starts a read of the sources already due, and says `reading` while one runs);
`GET /feed?order=top|latest&scope=all|posts|articles|signed|source:<id>|topic:<label>&q=&cursor=&limit=` and
`GET /items/<id>` for the same readers (keyset pages without originals, and one envelope with its original; neither
starts a read); `POST /refresh`, `POST /sources`, `POST /sources/<id>/enable`, `DELETE /sources/<id>`, `POST /starter`
(the starters missing, added back), `POST /curate` and `POST /items/<id>/verify` (check one envelope again on its
stored original) for a maintainer or the owner.


Run `pnpm --filter @intentic/ext-network test` and `pnpm --filter @intentic/ext-network build` from the repository
root. Tests use saved fixtures and injected transports, with no live network.

## Publishing: the `intentic-network/1` log

Since 2026-12-05 new posts and articles go to the intentic-network/2 log instead (see **Publishing** under
intentic-network/2 node). This log stays as it was: its doors still serve every entry, the Published tab lists its
entries under Earlier and can still withdraw one, and a draft already waiting in the queue is still written into it.

A sandbox publishes into one append-only log of its own, signed with its s2s identity key (`api.identity`, extension API
2.60.0; the key never leaves the daemon). Nothing enters the log but through the approvals queue:

```mermaid
sequenceDiagram
  participant P as Person or agent
  participant N as Network backend
  participant Q as Approvals queue
  participant D as Daemon
  participant R as Any reader
  P->>N: draft (view composer, or network_publish)
  N->>Q: POST /approvals, "proposed": performer intentic.network, digest, cosign offered|required
  Q->>D: a person's yes (with a passkey assertion when they choose, or when required)
  D->>N: perform(item, digest, cosign)
  N->>D: sign entry, then checkpoint (ext:intentic.network/log.entry, /log.checkpoint)
  R->>N: GET /door/intentic.network/log/* and /catalog
  R->>R: verify against the identity document pinned at the sandbox's address
```

- **Entry** (`src/log/entry.ts`): `{ v: 1, seq, publishedAt, record?, tombstoneOf?, cosign? }`, signed as
  `{ entry, sig, fingerprint }`: `sig` is the sandbox's hybrid Ed25519 + ML-DSA-65 signature over the canonical JSON
  of `entry` under the domain `intentic-s2s/1 ext:intentic.network/log.entry`, and `fingerprint` names the key set in
  the sandbox's identity document (or the one its `prev` vouches for).
- **Digest** a person approves: SHA-256 hex of the canonical JSON `{ protocol: "intentic-network/1", kind: "publish",
  record }` (or `kind: "withdraw", seq`). A passkey co-signature (`cosign`, `PasskeyCosign` in the contract) is a
  WebAuthn assertion whose challenge names `{ sandbox, item, digest }`; anyone checks it with `verifyPasskeyCosign`
  against the digest they recompute from the entry. It proves a person holding that passkey approved exactly this
  record; it does not name them.
- **Tree**: RFC 6962. Leaf = SHA-256(0x00 ‖ canonical JSON of the signed entry); nodes as RFC 6962. Tested against the
  Certificate Transparency reference roots. The tree is
  [`@intentic/network-protocol`](../../_shared/network-protocol)'s (`merkle.ts`, tested in `merkle.test.ts`), shared with intentic-network/2.
- **Checkpoint** (`src/log/checkpoint.ts`): the C2SP `tlog-checkpoint` body (`<host>/intentic.network`, size, base64
  root, then `published <ISO time>`, each line ending in a newline), with the hybrid signature over `{ body }` under
  `ext:intentic.network/log.checkpoint` beside it as JSON, since C2SP note signatures are Ed25519 only. A new
  checkpoint is signed after every append.
- **Withdrawal**: a tombstone entry names the earlier `seq`; the earlier entry's payload is erased from disk and served
  as `{ seq, erased: true, leaf }`, so the tree still verifies and the withdrawn words are gone. Copies others took are
  not recalled. A reader accepts an erased position only when a later entry withdrew it.
- **Doors** (`src/server/door.ts`, GET, no sign-in, `/door/intentic.network/<path>`): `log/checkpoint`,
  `log/entries?start=&end=` (at most 200), `log/proof/inclusion?index=&size=`, `log/proof/consistency?from=&to=`
  (base64 hashes), `catalog` (a schema.org `DataCatalog` of record types and counts, keywords and languages from
  settings, signed under `ext:intentic.network/catalog`), and `identity` (the s2s identity document, a convenience:
  a reader pins the one served at the sandbox's own `/s2s/identity`).
- **Reader** (`src/log/verify.ts`, pure): `verifyCheckpoint`, `verifyEntry`, `verifyLog` (every entry, erasures, root)
  and `verifyExtension` (consistency between two checkpoints of one log). What it proves: the sandbox signed exactly
  these entries in this order. What it cannot: that the content is true, or that the sandbox showed every reader the
  same log; witnesses (next stage) answer the second.

The draft reaches the queue through the daemon's own `POST /approvals` (declared in `permissions.daemon`), filed as
`proposed`: that door refuses a program's token any `approved`, so only a person's yes moves it on. Settings for publishing: `requirePasskey` (a plain yes no longer publishes), `authorName`, `catalogKeywords`,
`catalogLanguages`. `network_publish` filed v1 drafts until 2026-12-05; it now files v2 drafts.

## Following other sandboxes

A source of kind `intentic` is another sandbox's intentic-network/1 log, by its host or its own domain (`src/peers/`).
A source of kind `intentic2` is an author's intentic-network/2 log (see **Following v2 authors** under
intentic-network/2 node). The Peers tab follows either kind, v2 by default, and shows each followed log's version.
`src/server/following.ts` wires both readers to one transport, one set of witnesses and one Trust again.

- **Pinning.** Its address is resolved as the s2s layer does (`_intentic.<domain>` TXT, then `/s2s/identity`, verified),
  and the identity is pinned on first contact. A later key change goes through the contract's rotation table
  (`classifyIdentityChange`): a rotation or recovery its old key vouched for continues; anything else holds the source
  until a person presses Trust again.
- **Sync** (`src/peers/sync.ts`). Checkpoint, verified against the pinned keys; then only the entries past what was
  verified before, each verified; then the root rebuilt over the whole history kept here (every leaf is stored). A log
  that shrank, signed another root at the same size, or whose entries do not hash to the root it signed over the history
  already read is an **equivocation**: the source is held and both signed checkpoints are kept as evidence. A tombstone
  removes the withdrawn item from this store too.
- **Witnesses** (`src/peers/witness.ts`, `witnessMode`, off by default). `POST /door/intentic.network/witness/cosign`
  with `{ address, checkpoint }`: the witness resolves the address itself, verifies the checkpoint, and when it cosigned
  that log before, reads a consistency proof from the log's own door and cosigns (`ext:intentic.network/witness.cosign`
  over `{ origin, size, root, cosignedAt }`) only a checkpoint that extends the last one. A reader asks the witnesses in
  its `witnesses` setting after each sync and counts the cosignatures that verify. A log cannot show two readers two
  histories and get both cosigned by one witness. The same door cosigns intentic-network/2 checkpoints. It tells the two
  apart by which protocol's check the checkpoint passes, and reads the consistency proof from that protocol's door.
- **Mirrors** (`mirrorMode`, off by default): `mirror/<fingerprint base32>/log/checkpoint|log/entries|identity` serve a
  verified copy of a followed log in good standing, the origin's shapes, so a reader can sync while the origin sleeps
  and still verify against the origin's keys.
- **Guides** (`guideMode`, off by default): `guide/search?type=&keyword=&lang=` answers the signed catalogs of followed
  logs that match. The Discover search asks the guides in the `guides` setting and keeps only catalogs that verify
  against the identity found at each catalog's own address: a guide can leave a source out, not speak for it.
- **Trust levels**, shown per followed sandbox: L0 a pinned key; L1 an own domain its TXT record confirmed; L2 entries
  approved with a passkey (the share is shown); L3 a vouch in its identity document from an issuer in
  `trustedIssuers` (`verifyAttestation`). **Completeness**: entries verified against the checkpoint's size, and how many
  of the reader's witnesses cosigned that checkpoint. Neither says the content is true.
- **Only public hosts.** `src/net/public.ts` refuses loopback, private, link-local, carrier-grade NAT and the other
  IANA special-purpose addresses (the daemon's OAuth fetch's ranges, and the IPv6 forms that carry an IPv4 address:
  NAT64, IPv4-compatible, 6to4, Teredo), so a witness request, a guide result, or an address inside a DID document or a
  NIP-05 name cannot point this sandbox at its own network. A name is checked by every address it resolves to, then
  again in the connection's own lookup (`createPublicFetch`, Node's http client), so a name that answers public to the
  check and private to the connect (DNS rebinding) is refused at the connect; peers' requests go through the same
  transport. `createGuardedGet` reads such an address over https only, follows no redirect, and keeps a gap of a second
  between two reads of one host. `S2S_PRIVATE_HOSTS=1` lifts it for local tests, as for the s2s layer.

Not yet (2026-11-28): a write bridge to Atlas (an extension-held Falcon-1024 key bound to the sandbox by a signed
statement) was planned and is not built; nor is pushing a mirror to outside storage (S3, WebDAV). Before witness,
mirror or guide mode is turned on by default for hosted sandboxes, someone should weigh what serving other people's
content means for moderation (the EU Digital Services Act's hosting duties).

## intentic-network/2 node

The first node of the new protocol, [`@intentic/network-protocol`](../../_shared/network-protocol), lives in
`src/node/`. It runs beside v1 and shares nothing with it but the database file, the public-host guard
(`src/net/public.ts`), the s2s address resolution (`src/peers/net.ts`), `keysFor` (`src/log/verify.ts`) and the approvals
door. `server.ts` wires it in at one place: its tools join the tool list, its drafts are tried first in the approvals
hand-over, and its doors are tried first among the public routes. It is where new posts and articles are published, and
it follows other authors' v2 logs into the feed (`src/node/follow/`, source kind `intentic2`). The v1 log and the v1
peers keep working beside it.

```mermaid
sequenceDiagram
  participant B as B's node
  participant A as A's node
  participant R as Any reader
  B->>B: append Comment (parentItem inp://a/0/<leaf>), sign checkpoint
  B->>A: POST v2/notify { from: b, seq, leaf } (proof of work)
  A->>B: GET v2/log/checkpoint, log/entries, log/proof/inclusion
  A->>A: checkBundle against B's pinned keys, leaf, an edge to A's record
  R->>A: GET v2/index/refs?target=inp://a/0/<leaf>
  R->>R: checkBundle each item against its own author's keys
```

- **Tables** (migration 6, `src/node/schema.ts`, all prefixed `node_`):
  - `node_entries`: this node's own log (seq, leaf, the entry's canonical JSON, NULL once erased, key, type, op, time);
  - `node_checkpoints`: every checkpoint signed, by size;
  - `node_foreign`: other authors' entries this node accepted, each with the checkpoint and inclusion proof it was
    verified with and when;
  - `node_edges`: the reverse index (`edgesOf`) of every current record, own and foreign (target, rel, author, seq,
    key, time). A later put at a key replaces that key's rows, and a del removes them, so a count counts records;
  - `node_texts`: the words of each current record, with FTS5 (`node_search`) where SQLite has it, else escaped LIKE;
  - `node_drafts`: entries waiting for a yes;
  - `node_authors`: the identity pinned for each author that notified this node, and the last checkpoint verified.

  Migration 7 (`src/node/follow/follow-store.ts`) adds the followed logs, both removed with their source:
  - `follow_authors`: one row per `intentic2` source. It holds the address, host and pinned identity document, the
    state (ok, held, equivocation) with why, and the last checkpoint verified with its size. It also counts the
    entries a passkey co-signed and keeps the witnesses' cosignatures, the evidence of a hold and when the log was
    last read;
  - `follow_entries`: every entry read from that log (seq, leaf, key, canonical JSON), NULL once its author erased it.
    Every leaf stays, so each read checks the new entries against the whole history.
- **Writer** (`writer.ts`). It appends one entry at a time behind a lock. Each entry is checked against its schema and
  its record's profile. Then it computes the leaf and signs the new root as a checkpoint through
  `api.identity.sign("log.checkpoint", { body })`, with origin `<host>/intentic.network/2`. Only then does it write the
  entry, the erasures its `erases` names (the payload goes, the leaf stays) and the checkpoint, in one transaction. A
  signature that fails writes nothing.
- **Policy** (`policy.ts`, `publishing.ts`):
  - Authored content (`SocialMediaPosting`, `Article`, `BlogPosting`, `Comment`, `Person`) waits for a person's yes in
    the approvals queue, as v1 publishing does. Its queue item id starts `network2-`, and its digest is `entryDigest`
    of exactly what will be written. A passkey co-signature is offered, or required when `requirePasskey` is on; the
    entry carries it as `cosign`.
  - Likes, shares and follows, and taking one back, follow the new `interactions` setting: `approve` (the default)
    files them the same way, `auto` appends them at once.
  - `DataCatalog/self` is the node's own. It is rewritten by itself whenever the set of types the log holds changes,
    with keywords and languages from `catalogKeywords` and `catalogLanguages`.
  - Any other type waits for a yes. A choice that changes nothing (the same record already at its key, a del of
    nothing) files nothing.
  - Taking a reaction back is a `del` that also erases the entry that made it.
- **Publishing** (`build.ts`, `node-service.ts`). The composer in Settings › Network › Published and `network_publish`
  write a `SocialMediaPosting` (its text), an `Article` or a `BlogPosting` (a headline, or the opening line when there
  is none, a body and an https link), with keywords and a language. Each is checked against its profile before it is
  filed and goes through the policy above, so it waits for a person's yes. The Published tab lists the v2 log newest
  first, the catalog entries the node writes by itself left out of the list and its count, with a link to its public
  checkpoint. Withdraw on a current post or article files a `del` that erases every
  put the log holds at that key (`POST /x/<id>/retract/<seq>`). The v1 entries follow under Earlier.
- **Doors**, every one of the protocol's `DOORS` under `/door/intentic.network/v2/`, declared in the manifest. Queries
  are read with the protocol's schemas and answered in its shapes:

  | Door | Limits (per caller a minute, a day) |
  | --- | --- |
  | `GET log/checkpoint`, `log/entries?start=&end=` (at most 256), `log/proof/inclusion?index=&size=`, `log/proof/consistency?from=&to=` | 120, no day cap |
  | `GET log/stream`: server-sent `checkpoint` events, the latest when it opens, then each new one; ten minutes a stream, a comment every 25 s, at most 32 at once | 10, 5000 |
  | `GET record?key=`: the record now at a key, as a bundle | 120, no day cap |
  | `POST notify { from, seq, leaf }`: a solved proof of work, a body of at most 1 KB, and 20 a minute per sender counted by the node | 30, 5000 |
  | `GET index/refs?target=&rel=&cursor=&limit=`: bundles, oldest first | 60, 20000 |
  | `GET index/counts?target=`: current records per relation (`<Type>.<property>`, e.g. `Comment.parentItem`, `LikeAction.object`) | 120, no day cap |
  | `GET index/search?q=&type=&lang=&cursor=&limit=`: bundles, newest first | 30, 10000 |

  The public door hands a streamed answer on as it is written, so `log/stream` works through it.
- **Notify intake** (`intake.ts`, `authors.ts`). The node resolves the sender as `src/peers/` does and checks its
  identity against the pin (a key change with no vouch from the old key holds the author). It reads the checkpoint, the
  entry and its inclusion proof from the sender's own v2 doors through the guard, and checks the bundle with
  `checkBundle`. The verifier checks the hybrid signature against the pinned keys (`verifyExtensionPayload`, keys as
  `keysFor` finds them). The leaf must be the notified one. The entry must concern this node: an edge to one of its
  `inp://` references (an entry whose leaf matches, a key its log held, or itself), or a put or del of a key of that
  author's already indexed here. A checkpoint that does not extend the last one verified for that author (a
  consistency proof from its door) holds the author. Only then are the entry, its edges and words, and the pin written,
  in one transaction. A refused notify leaves nothing behind, not even a pin. At most four notifies are read at once.
- **Outbound notify** (`notify.ts`, `node-net.ts`). After an append whose record references another author's `inp://`
  record, or a del or edit that takes such a reference away, the node posts `notify` to each of those authors' nodes.
  It is best effort and runs in the background, through the guard, with the door's proof-of-work challenge solved
  (`/door/intentic.network/~challenge`, difficulty capped at 22 bits).
- **Index** (`bundles.ts`, `doors.ts`). An own entry is handed out with the latest checkpoint and an inclusion proof
  computed from the own log. A foreign one is handed out as it was verified. Erased positions are left out.
- **Tools** (`node-tools.ts`):
  - `network_react` (`action`: like, share or follow; `target`; `undo`);
  - `network_comment` (`text`, `parentItem`, `inLanguage`; the comment joins the parent's thread, `isPartOf`, when the
    parent is a comment this node holds);
  - `network_thread` (`target`, `rel` as `<Type>.<property>`, `limit`). It reads this node's own index for its own targets. For another
    author's target it asks that author's node and checks every bundle against its own author's pinned identity
    before showing its words; what does not verify is left out and named. Thread text is fenced as outside data, as
    `src/server/fence.ts` does.
- **Following v2 authors** (`src/node/follow/`, a source of kind `intentic2`, read by the poller like any source):
  - *Pinning*, as `src/peers/` does: the address is resolved the s2s way and the identity is pinned on first contact. A
    later key change continues only through `classifyIdentityChange` (a rotation or recovery its old key vouched for);
    anything else holds the source until a person presses Trust again.
  - *Holders* (`holders.ts`). The log is read from whoever holds a copy: the author's own v2 doors first, then any other
    holder, each answer checked against the author's pinned keys and an origin naming the author's address. A holder
    can be behind or wrong but is never trusted. No v2 mirror exists yet, so the author is the only holder today; a
    mirror joins by being listed in `extraHolders`. Every read goes through the public-host guard.
  - *Sync* (`follow.ts`). The checkpoint is checked with `checkCheckpoint` against the pinned identity. A larger log
    must extend the last one verified, by a consistency proof and `checkAppend`. Only the entries past those verified
    are read, 256 a page, and checked with `checkRange` against every leaf kept here: each at its place, its record
    fitting its key and profile, every erased position named by a later entry, all of it hashing to the signed root.
    A range that fails is read once more from a fresh checkpoint before the source is held: an entry erased between
    the two reads is served erased while the entry that erased it lies past the first checkpoint.
  - *Held with evidence.* A log that shrank, signed another root at the same size, or does not extend the history
    already verified is an equivocation. The source is held, and both signed checkpoints are kept with why. It is not
    read again until Trust again. Another holder that is merely behind, or serves a proof that fails, is passed over.
    A smaller log that is not the start of the verified history is evidence whoever served it.
  - *Commit.* The new entries, the feed's changes and the checkpoint are written in one transaction. That happens
    only while the source is still on, in good standing, and at the checkpoint the read started from. An entry its
    author erased loses its payload here too. A del, an erasure of what a key holds now, or a newer version the feed
    does not draw (blank words, say) takes the item out of the feed. The reader's `witnesses` are asked to cosign each checkpoint it verified.
  - *Feed items* (`follow-items.ts`): one per record key, its newest put. A `SocialMediaPosting` or `Comment` is
    drawn as a post, an `Article` or `BlogPosting` as an article. A type without a profile that carries a headline or
    name is drawn as a `CreativeWork`; other profiled types (likes, follows, the catalog, the profile) are not drawn.
    The name is the author's `Person/self` record, else the identity document's name. The proof's scheme is
    `intentic-log`: the signer's fingerprint, bound to the followed address (domain-verified when its TXT record
    confirmed it), with checks for the signature, the inclusion at the checkpoint's size, and the witnesses when one
    cosigned. The original is the bundle (entry, checkpoint, inclusion proof), so Verify again re-checks it with
    `checkBundle` against the pinned identity (`src/server/verify/reverify.ts`).

Suites: `node.integration.test.ts` runs two nodes behind a fake door that admits only declared routes and a notify only
with a solved proof of work. A posts; B comments with a strong reference and likes; A indexes both and serves the
comment as a bundle that verifies. The suite then checks one like after a second like, none after an unlike, and refuses
a wrong leaf, an unrelated entry and a stranger with nothing stored. `follow/follow.integration.test.ts` runs two nodes
and a witness behind the same fake door (`fake-door.testing.ts`):
- A publishes a post through `network_publish` and a person's yes;
- B follows A as an `intentic2` source, and the post shows in B's feed verified, with signature, inclusion and witness
  checks, and verifies again;
- a post A withdraws leaves B's feed, and its payload leaves B's store;
- a node at A's address with A's key serving another history is held as an equivocation with both checkpoints as
  evidence, and the witness refuses to cosign it. A second log of the same size is held the same way;
- an entry A erases between B's read of the checkpoint and of the entries leaves B reading on, not holding A;
- a post A blanks in place leaves B's feed, its old words with it.

`follow/proofs.test.ts` checks the follower's inclusion proofs against the protocol's.
`publish.integration.test.ts` publishes and withdraws through the composer's doors and reads the v2 log back as any
reader would. `writer.integration.test.ts` covers erasure, a failed signer and one record per key. `policy.test.ts`
covers the policy. `wiring.integration.test.ts` runs the real activation.

Not built yet (2026-12-05):
- Mirrors of v2 logs. The follower reads through any holder (`holders.ts`), but only the author's own doors are listed,
  and no sandbox serves a copy of another's v2 log.
- One pin per author across the node: notify intake (`node_authors`) and following (`follow_authors`) pin an author's
  identity separately, so a key change trusted in one is not trusted in the other. The intake still checks consistency
  only between two notifies of one author and asks no witness.
- A profile tool or editor: posts and articles are published to v2, a `Person/self` record is not.
- A first sync reads the author's whole log, page by page, with no cap, since the root is checked over every leaf.
- A followed record that answers or quotes another `inp://` record is drawn without it: a comment shows as a post of
  its own, not under its parent.
- Indexing scoped by other authors' catalogs.
- An author addressed by an own domain: it must notify under the address its log's origin names, its host.
- Search ranked by relevance (it is newest first).
- Proofs that scale: each answer recomputes from every leaf of the own log.
- Moving v1 entries into a v2 log. A v1 entry is proven by its own signature and its place in the v1 tree. A copy in
  the v2 log would get a new place and time, proven by the v2 checkpoint, and the only link back would be a reference
  that no v2 reader can check, since the protocol has no address for a v1 entry. v1 records are also feed-shaped, not
  v2 profiles, so many would need rewriting first. Each copy would need its own yes, or a batch approval the queue does
  not have, and a withdrawn v1 entry has no payload left to copy. So a copy would not carry the original's proof. The
  v1 log stays readable instead, and its entries stay withdrawable.
- Sealed records: the node stores, serves and relays them like any entry, but cannot seal or open one, since the
  sandbox's hkem/1 private key stays in the daemon and the extension API has `identity.sign` but no `identity.open`.
  A notify of a sealed entry is refused today, as it names none of this node's records.
- The `blob` door, and storing blobs.

## Key files

- [src/server/records.ts](src/server/records.ts): normalized JSON-LD and verification schemas.
- [src/server/store.ts](src/server/store.ts): migrations, retention, search and curation.
- [src/server/server.ts](src/server/server.ts): activation, automation fire and tools.
- [src/server/fence.ts](src/server/fence.ts): how network text reaches an agent, fenced as outside data.
- [src/log/verify.ts](src/log/verify.ts): what a reader checks about a log, without trusting its host.
- [src/node/follow/follow.ts](src/node/follow/follow.ts): following another author's v2 log, and when it is held.
- [src/server/following.ts](src/server/following.ts): the v1 and v2 readers of followed logs, wired together.
- [src/server/starter.ts](src/server/starter.ts): the starter sources, and when they are seeded.
- [src/server/verify/](src/server/verify/): checking ATProto repository proofs, Nostr profiles and NIP-05, and any stored
  original again.
- [src/NetworkView.vue](src/NetworkView.vue) and [src/feed/](src/feed/): the feed, on the rail; `feed/envelope.ts` is how
  an envelope reads on a card, `feed/variants.ts` which body each type
  draws.
- [src/NetworkSettingsView.vue](src/NetworkSettingsView.vue): sources, peers, publishing and curation, on Settings.
