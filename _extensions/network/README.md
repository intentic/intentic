# Network

Installs as **`intentic.network`** from the registry (Extensions → Browse), and is baked into no sandbox: one is itself without it, so it arrives only where someone reaches for it ([how it is delivered](../README.md#delivery)).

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
relays), the sandboxes it follows (Peers), this sandbox's own log and shelters (Published), the holder roles it plays for
others (Roles) and the curator's rules (Curation).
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
  portrait, Intentic's own hand-drawn layers (`@intentic/sandbox-contract`'s `art/key-portraits`) that the hash picks a hair,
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
  - `scheme`: `nostr-schnorr`, `atlas-falcon1024`, `atproto-repo`, `intentic-log` (a v1 or v2 log entry),
    `intentic-envelope` (an intentic-network/4 envelope), or `https` for no signature at all.
  - `signer`: the key, DID or fingerprint that signed.
  - `binding`: what ties the signer to the name on the card, as `{ kind: key | domain | handle | sandbox, value,
    verified, level? }`.
  - `via`: who relayed it.
  - `checks`: one entry per step, each `content-hash`, `signature`, `repo-inclusion`, `log-inclusion`, `key-set` (or
    `key-log`, on an item an intentic-network/3 read stored), `witnesses`, `handle` or `domain`, with `ok` and the value
    it was about. The view words each step itself.
  - `detail` and `checkedAt`.
- **`original`** is the source's own payload as it arrived: the Nostr event, the Atlas envelope, the ATProto record's
  repository proof (`{ uri, cid, did, rev, car }`), the sandbox's signed log entry, the intentic-network/4 envelope. RSS
  has none. "Verify again" and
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
`autoCurate` on, and one run at a time: a press within ten minutes of a start, or while that start is still being
answered, gets the same run back. The feed's press is module state (`src/curation.ts`), not the view's: it stays busy for
whichever feed is mounted, a refusal is still there after the reader left and came back, and the agents board opens at
the press through its launch card (`api.chat.launchAgent`), which hands over to the curator's own card, rather than after
the answer, wherever the reader had gone by then.

The views' doors under `/x/<id>`: `GET /snapshot` for anyone who reaches a view (sources, settings, the counts of each
scope of the feed's index; it also starts a read of the sources already due, and says `reading` while one runs);
`GET /feed?order=top|latest&scope=all|posts|articles|signed|source:<id>|topic:<label>&q=&cursor=&limit=` and
`GET /items/<id>` for the same readers (keyset pages without originals, and one envelope with its original; neither
starts a read); `POST /refresh`, `POST /sources`, `POST /sources/<id>/enable`, `DELETE /sources/<id>`, `POST /starter`
(the starters missing, added back), `POST /curate` and `POST /items/<id>/verify` (check one envelope again on its
stored original) for a maintainer or the owner.

Tests use saved fixtures and injected transports, with no live network (see **Building and publishing**).

## Publishing: the `intentic-network/1` log

New posts and articles go to the sandbox's intentic-network/4 author (see **Publishing** under intentic-network/4 node).
From 2026-12-04 to 2026-12-05 they went to an intentic-network/2 log, and until 2026-12-06 to an intentic-network/3
author, both now read only. This log stays as it was: its doors
still serve every entry, the Published tab lists its entries under Earlier and can still withdraw one, and a draft
already waiting in the queue is still written into it.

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
  [`@intentic/network-protocol`](../../_shared/network-protocol)'s (`merkle.ts`, tested in `merkle.test.ts`).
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
`catalogLanguages`. `network_publish` filed v1 drafts until 2026-12-04; it now writes intentic-network/4 envelopes.

## Following other sandboxes

A source of kind `intentic` is another sandbox's intentic-network/1 log, by its host or its own domain (`src/peers/`).
A source of kind `intentic4` is an intentic-network/4 author (see **Following authors** under intentic-network/4 node).
One of kind `intentic2` (an old v2 log) or `intentic3` (an old v3 author) is moved to `intentic4` on its next read.
The Peers tab follows either `intentic4` or `intentic`, v4 by default, and shows each one's version, with a v2 or v3
source that is still waiting to move and why. `src/server/following.ts` wires the readers
together.

- **Pinning.** Its address is resolved as the s2s layer does (`_intentic.<domain>` TXT, then `/s2s/identity`, verified),
  and the identity is pinned on first contact. A later key change goes through the contract's rotation table
  (`classifyIdentityChange`): a rotation or recovery its old key vouched for continues; anything else holds the source
  until a person presses Trust again. That includes a new key at an own domain whose TXT record names it, which was
  followed until 2026-12-22: a domain says where a sandbox is, never which key is its.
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
  histories and get both cosigned by one witness. It cosigns v1 checkpoints only: intentic-network/4 has no checkpoints.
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

## intentic-network/4 node

The node of [`@intentic/network-protocol`](../../_shared/network-protocol) lives in `src/node/`. Its author is
`inp://<author id>`, where the author id (`ia…`) is the hash of the inception statement that started its key set. Device
keys come into the set and leave it by signed statements. The sandbox's own author's inception brings in its s2s/2 key.
Each record travels in an envelope that one device key signed on its own, at the next count of that key, and is named by
the hash of its signed head. A record's key (`<Type>/<rkey>`) comes from its data: a post, an article, a blog post or a
comment carries its rkey as `identifier`, a like, a share or a follow is keyed by its target, and a profile or a catalog
is `self`. A host is only where an author can be found. The node holds its own author's envelopes and those of every
author it follows or was delivered, and serves them all, so it is a holder like any other. It shares nothing with the v1
log but the database file, the public-host guard (`src/net/public.ts`), the s2s address resolution (`src/peers/net.ts`)
and the approvals door. `server.ts` wires it in at one place: its tools join the tool list, its drafts are tried first
in the approvals hand-over, and its doors are tried first among the public routes.

```mermaid
sequenceDiagram
  participant B as B's node
  participant A as A's node
  participant R as Any reader
  B->>B: sign Comment (parentItem inp://a/SocialMediaPosting/<rkey>) at B's next count
  B->>A: POST v4/deliver { to: a, envelope, statements: B's signer from its inception, pow }
  A->>A: check B's key set, the envelope, an edge to one of A's records
  R->>A: GET v4/index/refs?target=inp://a/SocialMediaPosting/<rkey>
  R->>B: GET v4/keys?author=b (paged)
  R->>R: checkEnvelope each item against its own author's key set
```

- **Tables** (migration 11, `src/node/schema.ts`, all prefixed `node4_`): every envelope held, by author, device key,
  lane and count, with its record key, the envelope a DeleteAction names, whether only its husk is left and which
  DeleteAction covered it, and where it came from (`node4_envelopes`); key statements, in the order the set used them
  (`node4_statements`), and the highest count seen per device key (`node4_heads`); the reverse index of the public
  records that stand (`node4_edges`) and their words (`node4_texts`, FTS5 where SQLite has it); drafts waiting for a yes
  (`node4_drafts`); the sandbox's own author (`node4_self`); hosts proven to be an author's own node
  (`node4_locators`); and deliveries waiting (`node4_outbox`). Migration 12 (`src/node/follow/follow-store.ts`) adds
  `follow4_authors`, one row per followed author. Migration 13 (`src/node/roles/role-schema.ts`) adds the roles'
  tables: a shelter's inbox (`node4_inbox`) and the nonces of signed requests it took (`node4_nonces`), this author's
  shelters as last reached (`node4_shelters`), a registry's scope (`node4_scope`), a guide's holders and their checked
  catalog pages (`guide4_holders`, `guide4_pages`, `guide4_entries`) and a reader's spot checks (`node4_checks`). The v3
  tables (`node3_*`, `follow3_authors`, `guide3_*`) and the v2 ones (`node_*`, `follow_authors`, `follow_entries`) are
  kept as they were. v3 data is not carried into v4, since author ids changed. It is only read: the sandbox's own v3
  envelopes under Earlier, and a followed v3 author's host when its source moves (below).
- **Key set** (`self.ts`, `key-sets.ts`). On first use the node signs an inception with the sandbox's current s2s/2
  key, and the inception's hash becomes the author id for good. The inception names the sandbox's recovery key by the
  `isr2:` fingerprint its identity document publishes, when it has one. When the sandbox rotates its s2s key and the
  new identity document's `prev` vouches for it by a key in the set, the node writes a handover that the new key signs.
  The handover wraps that vouch and retires the old key at the counts it reached (`retires`), so the author stays the
  same. When the owner recovers the sandbox and the `prev` is the vouch of the recovery key the inception named, the
  node writes the same handover. This one removes every key of this sandbox still in force, at the counts this node
  reached with it (`removes`, at most 8). A rotation is handed over as soon as the node sees it. That happens at the
  next write, delivery or signed page, and at every pass of the roles poll (`roles.ts`). So two rotations in a row are
  both followed unless both fall between two passes. The daemon keeps only the latest vouch, so a rotation the node
  never saw leaves the new key vouched for by a key the set never took in. The node then writes nothing and says so,
  and only a recovery of the sandbox brings its key back in. The set is checked again at most once a minute, and at
  once when a signature comes back from a key the node did not expect. For any author, the node keeps the statements
  `checkKeySet` used, the void ones, plus up to 64 that wait on one it lacks, and at most 1024 in all. Of each it keeps
  the copy whose signature `checkKeySet` verified, or, when none could be checked yet, the copy it already held: a
  statement's id leaves its signature out, so another holder can serve it under one that does not verify, and that copy
  never replaces a good one.
- **Writer** (`writer.ts`). One envelope at a time, behind a lock. It checks the record with `checkRecord` (its profile,
  and that a work carries its `identifier`). It builds the head `{ v: 4, author, signer, n, at, body }`: the device
  key's next count, a signed time later than the author's last, the record's digest, and a person's passkey co-signature
  as `cosign` when there is one. It signs the head through `api.identity.sign("envelope", head)`. It checks the result
  as any reader would, against the author's own key set, then keeps it and settles its key in one transaction. A
  signature that fails writes nothing. One that came back from a new key is thrown away, and the envelope is written
  again once the key set has followed.
- **Settling** (`node-store.ts`). Each envelope taken in, written or received, settles the records around it with the
  protocol's `stateOf`: the versions at its key, the envelope a DeleteAction names, and the DeleteActions that name any
  of them. The latest version at a key stands (the later `at`, ties to the greater id). A DeleteAction by key takes down
  every version at that key it is later than. A DeleteAction by envelope takes down a one-off. The node drops the
  content of what is deleted and of what a later version superseded, keeping each one's husk (`{ head, sig }`), which
  still verifies and keeps its count accounted for. It keeps DeleteActions and consensus-tier records
  (`additionalType: intentic-ledger/1`) whole. The index follows what stands, and a shelter's inbox drops a delivery
  whose content went.
- **Policy** (`policy.ts`, `publishing.ts`):
  - Authored content (`SocialMediaPosting`, `Article`, `BlogPosting`, `Comment`, `Person`), and any DeleteAction of it,
    waits for a person's yes in the approvals queue. Its queue item id starts `network4-`. Its digest is the
    protocol's `approvalDigest({ author, body })` over exactly the record that will be signed. A passkey co-signature
    is offered, or required when `requirePasskey` is on, and is checked over that digest before the envelope is signed.
  - Likes, shares and follows, and taking one back, follow the `interactions` setting: `approve` (the default) files
    them the same way, and `auto` writes them at once. Taking one back is a DeleteAction of its key.
  - `DataCatalog/self` is the node's own. It is rewritten by itself whenever the set of types the author holds changes,
    with keywords and languages from `catalogKeywords` and `catalogLanguages`.
  - Any other type waits for a yes. A choice that changes nothing (the same record already at its key, a DeleteAction
    of nothing) files nothing.
- **Publishing** (`build.ts`, `node-service.ts`). The composer in Settings › Network › Published and `network_publish`
  write a `SocialMediaPosting` (its text), an `Article` or a `BlogPosting` (a headline, or the opening line when there
  is none, a body and an https link), with keywords and a language, at a new time id. Given an `identifier`
  (`network_publish`, `POST /x/<id>/publish`), they write a new version at that key instead, which replaces it for
  every reader. Each goes through the policy above. The Published tab lists the author's envelopes newest first,
  without the catalog, with a link to the signed catalog. Withdraw on a current post or article files a DeleteAction of
  its key (`POST /x/<id>/retract/<envelope id>`). Every version at that key keeps only its husk, here and at every
  holder that takes the DeleteAction.
- **Earlier** (`earlier/`). What the sandbox published as its intentic-network/3 author, and
  before that to its intentic-network/2 log, is listed under Earlier, read only: nothing new is written to either, and
  their doors are gone. The v1 log follows them, still served and still withdrawable.
- **Doors** (`doors.ts`, `catalog.ts`, `stream.ts`, `deliver.ts`). Every read door of the protocol is served under
  `/door/intentic.network/v4/` and declared in the manifest. Queries are read with the protocol's schemas and answered
  in its shapes, over every author the node holds:

  | Door | Limits (per caller a minute, a day) |
  | --- | --- |
  | `GET keys?author=&cursor=` (the key set, 64 statements a page, 404 when none is held), `envelopes?author=&key=&from=&to=` (a page of counts, each whole or as its husk), `envelopes/ids?ids=`, `heads?authors=` (husks counted as held) | 120, no day cap |
  | `GET stream`: server-sent `envelope` (whole or a husk) and `keys` events as the node takes them; ten minutes a stream, a comment every 25 s, at most 32 at once | 10, 5000 |
  | `GET record?author=&key=`: the latest version at a key, a record or the DeleteAction that took it down | 120, no day cap |
  | `GET blob` (answers 404: no blobs yet), `labels?subject=` (the labels this holder signed about authors the owner refused) | 60, no day cap |
  | `GET index/refs?target=&rel=&cursor=&limit=`: envelopes, oldest first | 60, 20000 |
  | `GET index/counts?target=`: records that stand, per relation (`<Type>.<property>`, e.g. `Comment.parentItem`) | 120, no day cap |
  | `GET index/search?q=&type=&lang=&author=&cursor=&limit=`: envelopes, newest first | 30, 10000 |
  | `GET catalog?cursor=&author=`: the signed catalog, `registry` and whichever other roles are on, 128 authors a page, the own author first | 60, no day cap |
  | `POST deliver`: a body of at most 1 MB, a solved proof of work, and 20 a minute per sender counted by the node | 30, 5000 |
  | `POST push`: a shelter's, a body of at most 1 MB (the sandbox door's ceiling, under the protocol's 8 MB) | 30, 5000 |
  | `POST inbox`: a shelter's, a body of at most 64 KB | 30, 5000 |
  | `GET guide/search?author=&type=&lang=&q=&cursor=&limit=`: a guide's | 30, 10000 |
  | `POST guide/announce`: a guide's, a body of at most 16 KB and a solved proof of work | 10, 1000 |

  The catalog page is signed with the author's device key, kept ten minutes, and signed again when what the node holds
  changed (or the roles did), at most every 30 s. It names the proof of work `deliver` asks (16 bits by default), and
  `guide/announce` asks when the guide is on (16 bits). A role's doors answer 404 while the role is off. No door is
  declared `wakes` (see Not built yet), so a shelter should be a sandbox that stays awake.
- **Deliver intake** (`deliver.ts`). A delivery names its recipient and carries the envelope and the sender's
  statements that read its signer in from the inception (`ancestryOf`, at most 32). It also carries a proof of work
  over the holder, the recipient and the envelope's id. So a node that holds none of the sender's key set still checks
  it. The node takes deliveries for its own author, and for the authors it shelters (see Roles). It checks the work, the
  key set and the envelope against it. It also checks that the envelope concerns its author: the record names the
  author or one of its records, or it is a newer version or a DeleteAction of something of the sender's the node
  already holds. Only then does it merge the statements and keep the envelope, settled, in one transaction. A sender
  over its rate gets 429 with `Retry-After`. An envelope already held is accepted again with nothing written, and a
  sealed one is refused.
- **Outbox** (`outbox.ts`). After a write whose record names another author, or that replaces or deletes a version that
  did, the envelope is queued for each such author, with the statements that read its signer in. A delivery goes to the
  shelters that author's `Person/self` lists, else to its own node as proven by its locator. It is retried with a
  back-off from 30 s to 6 h, honouring `Retry-After` on a 429 or 503, and given up after 20 tries, 7 days, or three
  404s. The proof of work is solved locally, refused above 22 bits. Every request goes through the public-host guard.
- **Tools** (`node-tools.ts`):
  - `network_react` (`action`: like, share or follow; `target`; `undo`, which files a DeleteAction of the action's key);
  - `network_comment` (`text`, `parentItem`, `inLanguage`; the comment joins the parent's thread, `isPartOf`, when the
    parent is a comment this node holds);
  - `network_thread` (`target`, `rel` as `<Type>.<property>`, `limit`). It reads this node's own index for its own
    records. For another author's record it asks that author's holders, and checks every envelope against its own
    author's key set before showing its words; what does not verify is left out and named. Thread text is fenced as
    outside data, as `src/server/fence.ts` does.
- **Following authors** (`src/node/follow/`, a source of kind `intentic4`, read by the poller like any source), by its
  author id or by a locator (a sandbox host or its own domain):
  - *Locator* (`authors.ts` `resolveLocator`). The address is resolved the s2s way. The node then reads the catalog
    there and the key set of the author that signed it, page by page from the `keys` door (at most 16 pages). It checks
    that the s2s identity document names a key in force in that set. The source keeps the author it first found. A
    locator that later answers as another author is reported on the source, not followed.
  - *Holders* (`src/node/client/`). The candidates are the author's own nodes (proven locators), the shelters its
    `Person/self` lists, any extra holder given, and the registries the guides in the `guides` setting name for it (and
    this sandbox's own guide, when it is one). A guide's answer is trusted for nothing. Each catalog page it hands over
    is checked against the key set of the registry that signed it, read from that registry. That registry's own catalog
    must name the same holder at the same address, so no holder can pin its claims on another's address. The author's
    key set is merged from what this node holds and what up to four holders serve, and checked with `checkKeySet`.
  - *Ranking and spot checks* (`client/rank.ts`, `client/holders.ts`). Each candidate's claim of the author is weighed:
    a registry's by its signed catalog entry, any other's by its `heads` door, cut to the key set. The ranking and the
    coverage take an optional `weight` (the protocol's `Weight`: what a range of counts is worth); nothing passes one
    yet, so every count weighs the same. Up to three registries' claims are spot-checked: on the two keys they claim most of, two counts drawn at random and always the highest they claim. Each
    count is asked of them and checked: an envelope or a husk that verifies at that count backs it. A registry that
    cannot back a count has failed. The check is kept (`node4_checks`), and the registry ranks last at this reader from
    then on. What is known is only what was shown: per key, the highest count this node holds verified, the counts the
    spot checks fetched included. No claim raises it, and each claim's max is cut to that or to the last count the claim
    says it holds, so a holder naming a huge max neither makes the others look incomplete nor costs the reader a thing.
    The candidates are read in order of coverage against that (`rankHolders`). The Peers tab shows each one: its role, what it holds of what is known, the guide that named
    it, whether it answered, whether the read took anything from it, and its spot check.
  - *Reading* (`read.ts`). From each holder, its heads for the author, cut to the key set. Then, per device key, the
    counts this node lacks among those the holder holds, page by page. Each one served is checked against the key set
    with `checkServed` before it is kept, a husk by its signed head since its content is gone. A later holder fills the
    gaps an earlier one left. At most 2000 envelopes a read.
  - *Duplicates.* Up to four counts this node already held are asked again of each holder. Another envelope at a count
    held is kept beside the first, and the device key shows as flagged. Nothing holds the source: it stays on and is
    read as before.
  - *Coverage*, per device key: the counts held, husks included, of the highest count seen, and whether it is flagged.
    The Peers tab shows it with the holders that answered. A gap is shown, not judged.
  - *Commit.* In one transaction, each reference whose standing record changed since the last read becomes a feed item.
    It leaves the feed when nothing stands there any more (a DeleteAction took it down) or its record is a type the feed
    does not draw. A version at the same key replaces the item.
  - *Feed items* (`follow-items.ts`): one per reference, its native id the reference the record stands at
    (`inp://<author>/<Type>/<rkey>`, or `inp://<author>/<envelope id>` for a one-off), which is also what likes and
    comments name. The proof's scheme is `intentic-envelope`: the device key that signed it, bound to the author id,
    with checks for the signature and the key set (`key-set`). The original is the envelope, so Verify again re-checks it
    against the key set as the node holds it then (`src/server/verify/reverify.ts`).
  - *Moving v2 and v3 sources* (`migrate.ts`). A source of kind `intentic2` or `intentic3` is moved on its next read.
    Its locator is its address, or, for a v3 source followed by its old `ik…` author id, the host its v3 row says it
    was found at. When that locator proves a v4 author as above, the source becomes `intentic4` under the same id,
    keeping its label, switch, items and curation. One that cannot move stays as it is, and its read fails saying why,
    on its source and on its Peers row. A v3 source with neither a host nor a domain cannot move, since an `ik…` id
    names nothing in v4: the owner follows it again by its host, domain or new author id. Adding a source as
    `intentic2` or `intentic3` adds it as `intentic4`, and an `ik…` address is refused, saying why.

### Roles (`src/node/roles/`)

A sandbox can hold other authors' envelopes for them in three roles, from Atlas. Each is a setting, off by default, any
of them on at once, and set on Settings › Network › Roles, which also shows what each holds. Before any role is turned
on by default for hosted sandboxes, someone must weigh the EU Digital Services Act's duties for hosting services
(notice and action, statements of reasons, transparency): a shelter or a registry stores and serves other people's
content. Until then they stay off by default.

- **Shelter** (`shelter.ts`, `roleShelter`, `shelterAuthors`). It admits the authors `shelterAuthors` names: an author
  id as it is, a host or domain resolved to the author whose node it is (kept ten minutes; one that cannot be checked
  keeps the author it resolved to before). Admission by rent is for later. For an admitted author:
  - `POST push` takes its own envelopes, with the key statements it carries, under a request it signed for this shelter
    (`signed.ts`: method, path, this holder, within five minutes, a nonce never seen, the body digest, a signer in
    force). The statements are merged into the author's key set, and each envelope is checked against it and refused
    one by one, saying why. A push carries whole envelopes only: what the author dropped to a husk reaches the shelter
    as the DeleteAction or later version that settles it there. An unadmitted author gets 403, an unsigned or malformed
    body 400, a request that fails 401.
  - The read doors serve what it pushed while it sleeps, and the catalog marks it `shelter: true`.
  - `POST deliver` for it is checked as a delivery to this node would be, then held in its inbox (and kept and indexed
    when public, so replies show while it sleeps) until it pulls with `POST inbox`, a signed request, and acknowledges
    the ids, which the shelter then drops. A delivery whose sender deletes it leaves the inbox when the DeleteAction
    reaches the shelter, and one that arrives after its DeleteAction is not held.
  - Bounds: 64 MB of envelopes per author (a push past it is refused), 1000 deliveries or 16 MB per inbox (a delivery
    past it gets 429 with an hour's `Retry-After`).
- **Registry** (`registry.ts`, `roleRegistry`, `registryAuthors`, `registryTypes`, `registryLanguages`). Its scope is
  every intentic-network/4 author this sandbox follows, the authors `registryAuthors` names, the authors it shelters,
  and up to 50 authors per word that the guides list with a type or language it names (each page checked against its
  own registry first). Each pass, up to 32 authors not synced for 15 minutes (or whose last sync failed) are read as a
  follower reads them (above): every holder ranked, spot-checked and read in order, each filling the gaps the ones
  before left, everything served checked before it is kept. A sheltered author's pushes are its sync. The catalog then
  lists them with their heads and gaps, the registry's types and languages, and the holders it read from as `peers`.
  The Roles tab shows each author, why it is in scope, what is held of what is known, its gaps, and every holder the
  sync weighed.
- **Guide** (`guide.ts`, `roleGuide`, `guideSeeds`). It hears of holders three ways, so no single list is where
  discovery starts: its seed list, an announcement (`POST guide/announce`, which pays proof of work over
  `{ door: "announce", holder, url }` and carries no trust), and the `peers` of every catalog page it read (gossip).
  It keeps up to 1000 holders: past that, gossip adds none and an announcement of a holder it does not know gets 503.
  Each pass it reads up to 16 holders not read for 30 minutes, from the holder itself, up to 8 pages each. It keeps a
  holder's pages only when every one checks against the key set that holder serves for itself and names the address it
  was read at; one that fails keeps its last good pages and shows the problem. `GET guide/search` answers by author,
  type, language or words with those signed pages, best coverage first: for an author, each page's coverage of it
  against what all the pages together claim; otherwise how many counts of the matching authors a page claims. Its own
  catalog says `guide` and names its best holders as `peers`.
- **Refused** (`labels.ts`, `refused`). One line per author (or any `inp:` reference) with a label word and a note.
  A refused author's push and sync are refused, it is listed on no catalog page, and the label, signed by this
  sandbox's device key as holder, rides on the refusal and is served at `GET labels`.
- **This author's shelters** (`client/shelter-client.ts`). Settings › Network › Published names them, first preferred;
  saving files this author's `Person/self` with them as `ContactPoint`s of type `shelter` (its other fields and contact
  points kept), for a person's yes like any profile change. After every write, and in `api.sleep.beforeSleep` right
  before a hosted sandbox sleeps, each shelter is asked what it holds (`heads`, `keys`). What it lacks is pushed: up
  to 64 envelopes and under 900 KB a request, with the key statements it lacks, at most 32 a request. Each request is
  signed by this sandbox's device key for that shelter, whose catalog is checked against its own key set first. In the
  poll the "Read Network sources" automation fires, each shelter's inbox is pulled, every delivery checked against its
  sender's key set and kept, and acknowledged. The Published tab shows each shelter: what it holds of what this author
  has, when it was last pushed to and pulled from, and what went wrong.
- **When the work runs** (`roles.ts`): in that poll (this author's key set first, so a rotation is handed over, then the
  shelters, the guide's pass and the registry's), on Run now in the Roles tab, and every five minutes while the backend
  runs (the guide's and registry's passes, each gated by its own gap).

Suites, all behind `fake-door.testing.ts`, which lets through only the routes the manifest declares:
- `node.integration.test.ts`: A posts on a person's yes. B follows A by its host. A edits the post by its identifier,
  and B's feed item is replaced. B comments (on a yes), rotates its s2s key, and likes (on its own). B's outbox delivers
  both, and A, which held none of B's statements, reads B's signer in from what each delivery carries. A counts and
  serves them, and both thread tools see them. B takes its like back, and the count drops. A withdraws the post: A and
  B keep only husks, B's feed drops it, and B's coverage still counts every count. A delivery A's door refuses with 503
  and `Retry-After` is tried again after it, until accepted.
- `follow/follow.integration.test.ts`: a count A's own node withholds is filled from another holder. A second envelope
  at a count, signed with A's key, flags the key without holding the source. A rotation of A's s2s key keeps the
  author, and Verify again passes over both keys. Two rotations with a pass of the roles between them are both
  followed, and two with none between them stop the writer, saying why. A recovery through A's recovery key keeps the
  author too, B verifying the lost key's envelope and the new key's. `intentic2` and `intentic3` sources move to
  `intentic4`, and one that cannot says why.
- `publish.integration.test.ts`: the composer's round trip through the real activation, read back and verified from the
  public doors alone, including an edit by identifier, withdrawal, the catalog, an altered approval, a forged
  co-signature and a required passkey. `writer.integration.test.ts` covers DeleteActions and husks, edits, heads, the
  consensus tier, a failed signer, undoing a like, key statements waiting on one not held, and which copy of a
  statement is kept (one whose signature verifies, never traded for one that does not). `client/rank.test.ts` covers
  ranking against shown maxima only. `policy.test.ts` covers
  the policy, and `wiring.integration.test.ts` the real activation.
- `roles/roles.integration.test.ts`: an author pushes to its shelter and sleeps, and a follower reads it from the
  shelter. A delivery waits in the shelter's inbox until the author wakes and pulls it, and leaves it once its sender
  deletes it. A registry syncs two authors, filling a count the shelter lost from another registry the guide names, and
  its catalog shows the right heads and the gap it could not fill. A guide ranks two registries by coverage, and a
  reader catches a third that signs an overclaiming catalog by spot-checking it. A guide hears of a holder by a paid
  announcement, and another guide hears of it by gossip. A shelter refuses an unadmitted author's push, and a request
  unsigned, altered, stale or replayed.

Not built yet (2026-12-06):
- A registry's live stream: it does not hold the `stream` door open to the holders it reads, so what arrives between
  passes waits for the next one (the poll, or five minutes).
- Admission to a shelter by rent: only the authors `shelterAuthors` names are admitted.
- A guide's own spot checks: it checks each page's signature against its holder's key set, not the counts a page
  claims; readers do that.
- Any role on by default, until the Digital Services Act question above is answered.
- `wakes`. A route declared `wakes` answers only at the secret URL from `api.sleep.wakeUrl`, and only while an automation
  on the extension's listener provider is on; this extension has no listener. So a sleeping hosted sandbox is not woken
  by a delivery: the sender's outbox retries until the sandbox is awake, and readers can use another holder.
- Rotations the key set cannot follow: two rotations that both fall between two passes (see Key set), or a recovery by a
  recovery key the inception did not name. The second covers a sandbox that had no recovery key when its node first
  wrote, and one whose owner made a new recovery key since. The node stops writing and says why.
- Finding its own author again. The node knows its author from its store (`node4_self`); a sandbox whose network store
  was lost along with its key starts a new author, since reading its old key set back from a shelter is not built.
- Sealed records: they are stored, served and relayed like any envelope, but the node cannot seal or open one, since
  the sandbox's hkem/1 private key stays in the daemon and the extension API has no `identity.open`.
- Blobs: the `blob` door answers 404 and nothing is stored.
- Labels beyond refusals: the `labels` door serves only the labels about authors the owner refused.
- A profile tool or editor: posts and articles are published, and `Person/self` only to set its shelters.
- An edit control in the Published tab: a new version by identifier is written through `network_publish` or the
  `publish` route only.
- Search ranked by relevance (it is newest first).

## Building

```sh
pnpm turbo run build --filter=@intentic/ext-network   # dist/: extension.js, the UI bundle, and server.js, the backend's
pnpm --filter @intentic/ext-network test
pnpm extension:standalone network                      # the folder its own repository holds
```

What the bundles carry:
- `dist/extension.js` leaves `vue`, `@tanstack/vue-query`, `@intentic/extension-api` and `@intentic/extension-ui` to
  the host, which hands its own instances to an installed bundle; everything else, `@intentic/sandbox-contract` and zod
  included, is inlined.
- `dist/server.js` inlines every dependency and imports only Node builtins. SQLite is `node:sqlite`, built into the
  Node that runs extension backends, so the store needs no native module.

## Key files

- [src/server/records.ts](src/server/records.ts): normalized JSON-LD and verification schemas.
- [src/server/store.ts](src/server/store.ts): migrations, retention, search and curation.
- [src/server/server.ts](src/server/server.ts): activation, automation fire and tools.
- [src/server/fence.ts](src/server/fence.ts): how network text reaches an agent, fenced as outside data.
- [src/log/verify.ts](src/log/verify.ts): what a reader checks about a log, without trusting its host.
- [src/node/writer.ts](src/node/writer.ts): how this sandbox signs an envelope, and why a failure writes nothing.
- [src/node/self.ts](src/node/self.ts): this sandbox as an author, its key set, and how a rotation is handed over.
- [src/node/node-store.ts](src/node/node-store.ts): what the node holds, and how DeleteActions and later versions leave
  husks.
- [src/node/follow/follow.ts](src/node/follow/follow.ts): following an intentic-network/4 author across its holders.
- [src/node/roles/roles.ts](src/node/roles/roles.ts): the shelter, registry and guide roles and when their work runs.
- [src/node/client/holders.ts](src/node/client/holders.ts): where a reader reads an author, in what order, and the spot
  checks that rank a registry last.
- [src/server/following.ts](src/server/following.ts): the v1 and v4 readers of followed sources, and the move of v2 and v3
  ones.
- [src/server/starter.ts](src/server/starter.ts): the starter sources, and when they are seeded.
- [src/server/verify/](src/server/verify/): checking ATProto repository proofs, Nostr profiles and NIP-05, and any stored
  original again.
- [src/NetworkView.vue](src/NetworkView.vue) and [src/feed/](src/feed/): the feed, on the rail; `feed/envelope.ts` is how
  an envelope reads on a card, `feed/variants.ts` which body each type
  draws.
- [src/NetworkSettingsView.vue](src/NetworkSettingsView.vue): sources, peers, publishing, roles and curation, on Settings.
- [../../_shared/network-protocol](../../_shared/network-protocol): the intentic-network/4 protocol; its README is the
  normative specification.
