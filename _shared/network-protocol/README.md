# network-protocol

intentic-network/3: authors named by their public keys, each record carried in an envelope one of the author's devices signed on its own, and the doors through which shelters, registries and guides hold and find them, every answer checkable with nothing but the author's key log.

```dag
{ "title": "Who holds what", "direction": "LR",
  "nodes": [{ "id": "device", "label": "Author's device", "note": "signs envelopes and key statements", "accent": "1" },
            { "id": "shelter", "label": "Shelter", "note": "write target and inbox", "accent": "2" },
            { "id": "registry", "label": "Registry", "note": "holds, indexes, signs a catalog", "accent": "3" },
            { "id": "guide", "label": "Guide", "note": "indexes registries' catalogs", "accent": "4" },
            { "id": "reader", "label": "Any reader", "note": "verifies with the key log", "accent": "5" }],
  "edges": [{ "from": "device", "to": "shelter" }, { "from": "shelter", "to": "registry" },
            { "from": "registry", "to": "guide", "dashed": true }, { "from": "guide", "to": "reader", "dashed": true },
            { "from": "registry", "to": "reader" }, { "from": "shelter", "to": "reader" }] }
```

This README is the normative specification. The package holds the pure part every implementation shares: zod schemas
for every shape, the bytes each signature covers, and the checks a reader runs. It holds no key, does no I/O and knows
nothing of sandboxes, so a browser, the daemon, an extension or a standalone registry run the same code. A host hands in
a `SuiteVerifier` (the signature suite's verify) and, to write, a `PayloadSigner`; in a sandbox the signer is
`api.identity.sign`.

The network extension's node (`_extensions/network`) is a host of this package. The daemon never imports the extension.

## Encoding

- **Canonical JSON** is RFC 8785 (`canonicalBytes` in [src/bytes.ts](src/bytes.ts)): keys sorted at every depth, no
  whitespace, one spelling per number. Every hash and every signature here is over canonical JSON.
- **Keys and signatures** travel as base64url without padding. Hashes are lowercase hex. Base32 is RFC 4648's,
  lowercase, without padding.
- **Times** are `YYYY-MM-DDTHH:MM:SS.sssZ` exactly (UTC, milliseconds), so they order as strings.
- **Unknown fields are kept.** Every signed object (envelope head, key statement, request, catalog page, label, device
  key) accepts fields this version does not know, at every depth (an erasure, a removal, a vouch, a head), and they are
  inside what was signed. A reader never drops them, or the signature and the id stop matching.

## Identity

**A public key is the identity; a host is only a locator.** Moving to another host, or adding a laptop, never changes
who an author is.

- **Key id:** `ik` + base32(SHA-256(`"intentic-network/3 key hsig/1\n"` ‖ the raw hsig/1 public key)). That is 54
  characters of `a-z2-7`, so it fits a URI authority and a DNS label.
- **Author id:** the key id of the author's genesis key, the first device key that signed for it. It never changes,
  whatever keys come and go later. An author is written `inp://<author id>`.
- **Device key:** `{ hsig, hkem?, sandbox?, name? }`. `hsig` is the hsig/1 public key it signs with (Ed25519 and
  ML-DSA-87, 2624 bytes). `hkem` is the hkem/1 public key a sealed record reaches it under (X25519 and ML-KEM-1024,
  1600 bytes). `sandbox` is the s2s sandbox id when the device is a sandbox. `name` is what a person calls it.
- **Recovery key:** `{ hsigRoot }`, an hsig-root/1 public key (SLH-DSA, 96 bytes): the s2s/2 recovery key, kept
  offline. Nothing routine needs it. A genesis may name it by its s2s/2 fingerprint instead, `isr2:` +
  base32(SHA-256(canonical `{ hsigRoot }`)), since that is all a sandbox's identity document publishes of it.
- **For a sandbox,** the genesis key is its current s2s/2 hsig/1 key. s2s/1 keys sign nothing in this version.

### What every signature covers

Every signature in intentic-network/3 is the one a sandbox already makes for an extension:

```
api.identity.sign(purpose, payload)
  suite:   hsig/1, under the suite domain "s2s/2:ext"
  message: "ext:intentic.network/<purpose>\n" ‖ canonical JSON of payload
```

| Purpose | Payload | Signed by |
| --- | --- | --- |
| `envelope` | the envelope's `head` | a device key |
| `key-log` | a key statement's `statement` | a device key in force, or the recovery key |
| `request` | a signed request's `request` | a device key in force |
| `catalog` | a catalog page | one of the holder's device keys in force |
| `label` | a label | one of the holder's device keys in force |

The recovery key signs the same message under hsig-root/1 with the same suite domain, offline. Signatures are 4691
bytes (hsig/1) or 29856 bytes (hsig-root/1). The code is in [src/author-id.ts](src/author-id.ts).

## The key log

An author's key log is a chain of self-certifying statements that add and remove its device keys, verified from
genesis ([src/key-log.ts](src/key-log.ts)). Any holder serves it. Nobody vouches for it but the keys themselves.

### Statements

A statement travels as `{ statement, sig }`. Its id is SHA-256 hex over the canonical `{ statement, sig }`, signature
included. Every statement has:

| Field | Meaning |
| --- | --- |
| `v` | `3` |
| `author` | the author id |
| `n` | its place in the chain, 0 to 255 |
| `prev` | the id of the statement before it; absent only at place 0 |
| `at` | when it was signed; never earlier than `prev`'s |
| `signer` | the key id that signed it, or `"recovery"` |
| `op` | one of the five below |

| `op` | Adds | Who signs | Rules |
| --- | --- | --- | --- |
| `genesis` | `key` (a device key), `recovery?` (a recovery key, or only its `isr2:` fingerprint) | the key itself | only at place 0; `signer` and `author` are the key's id |
| `add` | `key` | a key in force, or the recovery key | the key was never in the log before |
| `remove` | `key`, `upTo`, `sealedUpTo` | a key in force (itself included), or the recovery key | the key is in force |
| `vouch` | `key` (with `hkem` and `sandbox`), `vouch`, `removes?` (1 to 8 removals) | the new key | an s2s/2 rotation; below |
| `recovery` | `recovery` (the next recovery key) | the recovery key only | while the log knows only a fingerprint, it names the key with that fingerprint |

**Removal bounds.** A removed key keeps what it signed up to `upTo` on the public lane and `sealedUpTo` on the sealed
lane; whatever it signed above those counts is void. A stolen key's later work is cut off by count, not by a clock it
could lie about. `upTo: 0` voids everything it signed. A removed key never comes back.

**Statements stand.** Removing a key does not undo statements it signed while in force. A thief who adds a key of its
own before the owner notices has to be removed along with it.

**A recovery key named by fingerprint.** A log whose genesis names only the recovery key's fingerprint cannot check a
signature by it until a statement shows the key. Two kinds of statement show it, when the key they carry has the
fingerprint the log names:

- a `vouch` wrapping the recovery key's s2s vouch (below), which carries the key;
- a `recovery` statement naming that very key as the next one, signed by it. To name a different successor, the
  recovery key first names itself, then the successor.

From then on the log knows the key, and every statement the recovery key signs is checked under it. Until then, an
`add` or `remove` signed by the recovery key is dropped. The fingerprint is SHA-256 over the key, so naming the
fingerprint binds the key as firmly as naming the key itself.

### Reading a key log

`checkKeyLog(author, statements, verify, { genesis? })` takes up to 1024 statements in any order, from any number of
holders:

1. Parse each statement and drop duplicates by id.
2. Start from each genesis statement of the author. Its key's id must be the author id, and it must verify under that
   key.
3. Place each further statement after the one its `prev` names. It must have the same author, `n` one more, an `at` no
   earlier, and a signer allowed for its `op` (table above) that verifies.
4. Where two geneses verify, keep one by the genesis rule and drop the other's whole branch. Where two statements claim
   a later place (a fork), keep one and drop the other's whole branch, by the conflict rule.
5. What remains is one chain. Its last statement is the log's head.

Every statement left out is listed with why. The log fails only when no genesis statement of the author verifies.

**The conflict rule**, applied at every fork after genesis:

1. The branch that leads to the newer recovery act wins. A recovery act is a statement signed by the recovery key, or a
   `vouch` the recovery key made, whether the log named the key or only its fingerprint; its time is the one the
   recovery key signed (the statement's `at`, or the vouch's `at`). The owner's recovery key always settles a fight: a
   thief holding a key that an older recovery brought in can wrap that recovery's vouch again at an earlier place, but
   its time stays the old one, so the owner's newer recovery beats it.
2. Otherwise a statement that removes a key (a `remove`, or a `vouch` with `removes`) beats one that does not. A removal
   racing an addition wins.
3. Otherwise the lower statement id wins.

A device whose statement lost signs it again after the winner. Two honest devices rarely collide; a thief racing the
owner loses to a removal, and to the recovery key.

**The genesis rule.** An author has one genesis: its id is the genesis key's, and an honest device signs it once. Two
geneses mean the genesis key signed twice, which only a leaked key (or a node that lost its database) does, and are
evidence of it. Each names its own recovery key, so the recovery rank never decides between them: a thief holding an old
genesis key could otherwise name a recovery key of its own and win. A reader that already holds a genesis of the author
passes its id as `genesis`, and that genesis stands whatever the other's id. A reader that holds none cannot tell the
two apart from the statements alone and keeps the lower id, which a thief can choose by trying signing times: so a
leaked genesis key can still mislead a reader that meets the author for the first time at a holder serving the thief's
genesis, though never the holders and followers that already hold the author. Either way the other genesis is listed
among the dropped statements as a second genesis.

**Read from more than one holder.** A holder can serve a stale log, leaving out a removal so a removed key still looks
in force. It cannot invent statements. A reader that cares merges what several holders serve, and the author's shelter
(its stream sends new statements as they arrive).

### Rotation through s2s

A sandbox rotates its s2s/2 key set on its own, and afterwards `api.identity.sign` signs with the new key only. The
new identity document carries `prev`, the old key set's vouch for its successor (or the recovery key's). The node
wraps that vouch, exactly as the daemon made it, in a `vouch` statement signed by the new key (`vouchFromDocument`
gives the inputs). A reader accepts it when:

- the vouch's fingerprint is s2s/2's over the keys it shows: `isk2:` + base32(SHA-256(canonical `{ hsig, hkem }`)) for
  a key set, `isr2:` + base32(SHA-256(canonical `{ hsigRoot }`)) for a recovery key;
- the voucher is a key in force in this log (with the same `sandbox`, when the log recorded one), or the log's recovery
  key, matched by fingerprint, so a log that knows only the fingerprint follows a recovery and learns the key from it;
- its signature verifies over canonical `{ sandbox, successor, by, fingerprint, at }` under the suite domain
  `s2s/2:identity-prev`, where `successor` is the new key set's `isk2:` fingerprint;
- the new key was never in the log.

So no rotation ever needs the old key to sign anything new, and none orphans the author, a recovery included when the
genesis named the recovery key or its fingerprint. The node normally lists the old key in `removes` with its last
counts.

### Keys in force

- **By count, for envelopes.** `keyStatus(state, signer, lane, n)` says whether something a key signed at count `n` on
  a lane stands: `ok`, `void` (the key left with a lower bound) or `unknown` (the log never added it). Envelopes are
  judged against the log's head this way.
- **Now, for requests, catalogs and labels.** `keyInForce`: added and not removed.
- **At a time, for display.** `keysInForceAt` uses the signed times of the statements that added and removed each key.
  A signed time is only the signer's word, so nothing is accepted or refused by it.

### Locators

A host is a locator for an author when it can show the author's key log, and a reader trusts it as one when:

- **For a node's own author:** the node's catalog (`GET catalog`) names its author id as `holder`, the node serves that
  author's key log (`GET keys`), and the s2s/2 identity document the host already serves names an hsig key that is in
  force in that log (`locatorBinds`). No daemon change is needed.
- **For a shelter:** the author's `Person/self` record lists it as a `ContactPoint` with `contactType: "shelter"` and
  its door address as `url`, first preferred (`sheltersOf` in [src/records.ts](src/records.ts)), and the shelter's
  catalog marks the author with `shelter: true`.

## The envelope

The envelope is the one wrapper the network carries ([src/envelope.ts](src/envelope.ts)). It holds one operation on one
record key of one author, signed on its own by one of the author's device keys. Anyone holding it and the author's key
log can verify it: no checkpoint, no proof, no trust in whoever served it.

```
{ head, sig, record? | sealed? }
```

`head` is exactly what the device signs, for the purpose `envelope`:

| Field | Meaning |
| --- | --- |
| `v` | `3` |
| `author` | the author id |
| `signer` | the device key's id |
| `n` | the signer's count on this lane, from 1 |
| `lane` | `"sealed"` for the sealed lane; absent for the public one |
| `at` | the device's clock when it signed; it orders versions of a record and nothing else |
| `op` | `put` or `del` |
| `key` | the record key, `<Type>/<rkey>` |
| `body` | a put's: SHA-256 hex of the canonical JSON of the record (or sealed record) it carries; absent on a del |
| `erases` | optional, 1 to 64 earlier envelopes of this author, each `{ signer, n, lane? }`, distinct, never this one |

- A `del` carries nothing. A public `put` carries `record`. A sealed `put` carries `sealed` and has `lane: "sealed"`. A
  `del` of a sealed record may ride the sealed lane too.
- **Id:** SHA-256 hex over the canonical `{ head, sig }`. The record is covered through `body`, so a large record
  never makes the signed payload large.
- **Limits:** the head is at most 4 KB of canonical JSON and the whole envelope 512 KB. A record is at most 64 KB; a
  sealed body at most 96 KB of base64.

**Verifying an envelope** (`checkEnvelope(envelope, keyLog, verify)`), in order:

1. Within the size limits.
2. `head.author` is the author whose key log was given.
3. `keyStatus` of the signer at its lane and count is `ok`.
4. `sig` verifies under the signer's hsig/1 key, for `envelope`, over `head`.
5. What it carries hashes to `body`; a record fits its key and its type's profile (below); a sealed record sits at a
   valid record key.
6. No reference in the record names an author by host (the strict log's `inp://<host>` forms).

**Writing.** The device takes its next count on the lane, its clock, the digest of what it carries, and signs the head
(`buildEnvelope`). In a sandbox that is `api.identity.sign("envelope", head)`.

**Approval.** A host that has a person approve an envelope before its device signs it (a sandbox's approvals queue) shows
them `approvalDigest(head)`: SHA-256 hex over the canonical `{ protocol, kind: "envelope", author, op, key, body?, lane?,
erases? }`, leaving out what the device only takes at signing (its key, count and clock). The head may carry the host's
proof of that yes as `cosign` (in a sandbox, a passkey's assertion over the digest). It is an unknown field to this
version, so it is inside what the device signs. A reader that knows its form checks it over `approvalDigest(head)`; one
that does not still verifies the envelope.

## Counters, lanes and gaps

**Each device key keeps its own counter**, 1, 2, 3…, per lane. Devices never coordinate. An author's history is the
union of its keys' counts.

**Gaps are allowed and visible.** A count no holder has shown is a gap: a registry dropped it, or a device burnt a count
on a draft it never sent. A gap is never a reason to refuse an envelope or distrust a holder. It is a reason to ask
another holder ([Heads and coverage](#heads-and-coverage)).

**Duplicates are kept and flagged.** Two different envelopes at one key, lane and count are both kept and both served,
and the key is flagged (`duplicateCounts`, `flaggedKeys` in [src/heads.ts](src/heads.ts)). An honest device never signs
twice at a count, so a duplicate means a cloned or stolen key; the owner removes it. Neither envelope is refused.

**A restored device takes a new key.** A device restored from a backup cannot know which counts it already used. It
gets a new key (an `add` from another key in force, or for a sandbox an s2s rotation), and the old one is removed with
the last count the owner trusts.

**Sealed envelopes ride their own lane, with their own count.** Had sealed envelopes shared the public count, every
private message would leave a gap in the public sequence, and anyone could count them. Having no count at all would let
a stolen key forge sealed envelopes forever, since a removal could then only cut them off by a signed time, which the
thief chooses. A separate count keeps both: `sealedUpTo` bounds a removed key's sealed work, and the public count shows
nothing private. The sealed lane is never in heads or catalogs. What it still shows: anyone holding two sealed
envelopes of one key learns how many sealed envelopes that key signed between them.

## Versions, deletion and erasure

**Supersession** ([src/envelope-state.ts](src/envelope-state.ts)). Of every version an author signed at one record key,
from any of its devices, the current one is the one with the later `at`; at the same `at`, the greater envelope id.
Every reader applies the same rule, so two readers holding the same envelopes agree.

- A current `put` is the record. A current `del` means there is none. Putting again with a later `at` restores it.
- A device whose clock runs ahead wins until it is corrected. A holder should refuse an envelope signed well ahead of
  its own clock (its policy; nothing a reader can check).

**Erasure.** `erases` asks holders to delete the content of earlier envelopes of the same author, named by signer, count
and lane, whichever key signed them. A holder that complies serves a stub in their place:

```
{ erased: { author, signer, n, lane? }, by: <the eraser's envelope id> }
```

- A stub carries none of the content. It stands only when its eraser verifies and names that slot (`checkErased`), so
  an erased count is accounted for, not a gap. Heads count stubs as held.
- A holder may keep an erased envelope's id and answer a request for it with the stub.
- An erased envelope is no version at all. To take a record down for good, an author puts a `del` at its key that
  erases its earlier versions.

**Consensus-tier records are never sealed or erased.** A record whose `additionalType` is `intentic-ledger/1` belongs to
the parked ledger: `sealRecord` refuses to seal one, `openSealed` refuses one found sealed, and holders refuse an
eraser that names one (`checkEnvelopeErasures`). An eraser can reach a holder before the record it names, so a holder
that already took one keeps a consensus-tier record whole when it comes, and serves it rather than a stub at its count.
A `del` of its key hides it from the social tier and undoes nothing on the ledger. Its profiles allow no free text, so nothing personal lands where it cannot be erased.

## Records

- **Shape** ([src/records.ts](src/records.ts)): `{ "@context": "https://schema.org", "@type": … }`, at most 64 KB of
  canonical JSON.
- **Profiles** for the types the protocol gives meaning to:

  | Type | Key | Required | References |
  | --- | --- | --- | --- |
  | `SocialMediaPosting` | time id | `text` | `sharedContent` (a quote), `mentions` |
  | `Article`, `BlogPosting` | time id | `headline` | `mentions` |
  | `Comment` | time id | `text`, `parentItem` | `parentItem`, `isPartOf` (the thread's first record): content |
  | `LikeAction`, `DislikeAction`, `ShareAction`, `BookmarkAction`, `AgreeAction`, `DisagreeAction`, `VoteAction` | derived from `object` | `object` | `object`: content |
  | `EndorseAction` | derived from `object` | `object` | `object`: an author or content |
  | `FollowAction` | derived from `object` | `object` | `object`: an author |
  | `Person` | `self` | `name` | none; `contactPoint` lists its shelters |
  | `DataCatalog` | `self` | `dataset` (the types the author publishes) | none |

  "Content" is an envelope, a record by key, or another network's record or page.
- **Open world.** Any other type is a record too (`Legislation`, `Recipe`, a type of your own): carried, hashed,
  verified and indexed by its relations like the rest.
- **Profiles only grow.** They gain optional fields only, and keep fields they do not know.
- **Keys** ([src/record-key.ts](src/record-key.ts)) are `<Type>/<rkey>`: a 13-character time id for authored work;
  `self` for what an author has one of; and for an action taken once per target, the first 128 bits of SHA-256 over the
  target's URI, so liking a post twice is one key and a changed vote is a newer version of the first.

## References

Written inside the record as `{ "@id": "<uri>" }` ([src/refs.ts](src/refs.ts)), so they are part of what the author
signed:

| URI | Names |
| --- | --- |
| `inp://<author id>` | an author |
| `inp://<author id>/<envelope id>` | one envelope, exactly (64 hex characters: the hash of what was signed) |
| `inp://<author id>/<Type>/<rkey>` | a record by key, whatever its current version |
| `at://…` with `cid` beside it | an ATProto record, pinned by its CID |
| `nostr:<event id>` | a Nostr event |
| `https://…` | a web page |
| `ni:///sha-256;<base64url>` | a blob, by the hash of its bytes (RFC 6920) |

An envelope reference pins one version, as ATProto's `uri + cid` does. A record reference follows the current version,
which suits a profile. An index keys what points at a thing by the URI as `formatReference` spells it.

**Relations are open.** Any property holding a reference is a relation named `<Type>.<property>`
([src/record-edges.ts](src/record-edges.ts)): `Comment.parentItem` is a reply, `LikeAction.object` a like,
`Legislation.legislationChanges` an amendment. The protocol keeps no list, so a type it has never heard of files its
relations too. A reference in a nested object is filed under the nearest property. Every index derives the same edges.

**The strict log's forms** (`inp://<host>`, `inp://<host>/<seq>/<leaf>`, `inp://<host>/<Type>/<rkey>`, intentic-network/2)
are read by [src/log-refs.ts](src/log-refs.ts) for the parked ledger. An envelope's record may not use them. Where a
URI could be read either way, an `ik…` author id wins.

## Sealed records

A sealed record is readable only by its recipients, carried in an envelope any holder relays and stores without being
able to open it ([src/sealed.ts](src/sealed.ts)).

- **KEM-DEM:** a fresh content key encrypts the record under AES-256-GCM. For each recipient the host's hkem/1 makes a
  one-time key that wraps the content key. Up to 64 recipient slots. A larger group gets a group key sealed to its
  members once, and records are sealed to the group.
- **Recipients are device keys.** An author is reached through every key in force in its key log that names an `hkem`
  (`recipientsOf`), so sealing to Bob means one slot per Bob device.
- **Bound to its place:** the body and every slot are bound to `{ protocol: "intentic-network/3", author, key }`, so a
  sealed record copied into another author's envelope, or to another key, does not open.
- **Hiding the recipient:** a slot may carry `to`, the first 128 bits of SHA-256(`"intentic-network/3 recipient\0"` ‖
  the recipient's hkem public key), so the recipient finds its slot at once. Anyone holding that key can compute it, so
  a sender who must hide the recipient leaves it out and the recipient tries the slots.
- **Hiding the type:** under `Sealed/<rkey>` only recipients learn what the record is. Under any other key the type is
  public and the opened record must fit it, including the once-per-target rule, so a sealed vote is still one vote.
- **Still public:** that the author wrote something, when, how big, and to how many. The count is on the sealed lane.
- **Keys:** the host hands in `SealKem` and `OpenKem`. In a sandbox the private key stays in the daemon, so opening needs
  an `api.identity.open` door beside `api.identity.sign` (not built yet).

## Blobs

- A blob is bytes of any size, named `ni:///sha-256;…` by the SHA-256 of its bytes. A record points at one with a media
  object's `contentUrl` (with `contentSize` and `encodingFormat`) or as a reference.
- Any holder may store and serve it (`GET blob?sha256=`). A reader checks it by hashing what it gets.
- A private file is encrypted before it is hashed, and its key travels in a sealed record, so a holder of both can read
  neither.

## Heads and coverage

Registries may drop data. Readers cope by ranking holders by how complete they are, from counts alone
([src/heads.ts](src/heads.ts)).

- **Ranges.** Counts held are written as inclusive ranges, ascending, neither overlapping nor touching: "1 to 57 except
  23" is `[[1, 22], [24, 57]]`. At most 256 ranges.
- **A key's head:** `{ key, max, held }`, the highest count the holder knows for that key and the counts it holds
  (stubs included), public lane only. `held` ends at or before `max`. An author's heads are `{ author, keys }`, at most
  64 keys. `gapsOf(held, max)` is what is missing.
- **Merging** heads from several holders takes, per key, the highest `max` any of them knows and every count any of them
  holds (`mergeHeads`).
- **Trust a max only once shown.** A holder could claim a huge `max` to make everyone else look incomplete. A reader
  counts a `max` only after some holder has served it the envelope at that count, verified.
- **Clipping to the key log** drops keys the log never added and cuts a removed key to its `upTo` (`clipHeads`).
- **Coverage** of a holder, for the authors asked about: per key, the counts it holds from 1 to the highest count known,
  against the sum of those highest counts (`coverageOf`). The ratio is 1 when nothing is known.
- **Ranking:** by coverage ratio, then by envelopes held, then by name, so the order is stable (`rankHolders`).
- **Spot checks.** A reader asks a holder for a few counts drawn at random from what it claims to hold of a key
  (`spotCheck`), fetches them with `GET envelopes`, and verifies them. A count it cannot answer with an envelope or an
  explained stub (`missedCounts`) is a claim it could not back. A catalog claim is signed, so a holder caught this way
  has signed the lie.

## Roles

Three roles, from Atlas. One node may play several, and says which in its catalog. An author's own node is a holder too,
serving the read doors over what it keeps.

| Role | Does | Doors it adds to the read doors |
| --- | --- | --- |
| **Shelter** | the write target and inbox for the authors it shelters, named in their `Person/self` | `push`, `deliver`, `inbox` |
| **Registry** | holds and serves the authors and types it chooses, pulls them from shelters and other registries, indexes them, signs a catalog of what it holds | the index doors |
| **Guide** | indexes registries' signed catalogs and answers "who holds this?" with those signed pages | `guide/search`, `guide/announce` |

**How a registry keeps up**, for each author it carries: `GET heads` from its peers and compare; `GET envelopes` for the
ranges it lacks; `GET stream` for what arrives; `GET keys` when a signer is unknown. It verifies every envelope against
the key log before it keeps it, and serves stubs for what was erased.

**Bridges.** A bridge reads another network; it never becomes an author of what it read. Foreign content keeps its own
proof (an ATProto record under its repository's signed commit, a Nostr event under its own signature) and is never
re-signed into an envelope. A record here that is about it references it by its own URI: `at://` with its `cid`, or
`nostr:<event id>`, which is the hash of the signed event.

## Doors

What a holder serves, relative to where it mounts them ([src/doors/node-wire.ts](src/doors/node-wire.ts)). A sandbox mounts them at
`/door/intentic.network/v3/`. Every query and body has a zod schema there with its limits. Query values are strings;
numbers are coerced, and a list is comma-separated with each item once.

### Read doors

Every holder serves these over what it holds. Each answer verifies on its own against the author's key log.

| Door | Query | Answer |
| --- | --- | --- |
| `GET keys` | `author` | `{ author, statements }`: the author's key log as this holder has it, at most 256 statements |
| `GET envelopes` | `author`, `key` (a device key id), `from`, `to` (inclusive, fewer than 256 apart), `lane` (`public` by default) | `{ envelopes }`: envelopes and stubs it holds in that range; a count it lacks is absent, and two at one count are both served |
| `GET envelopes/ids` | `ids` (up to 64 envelope ids) | `{ envelopes }`, as above: whatever their author |
| `GET heads` | `authors` (up to 64) | `{ heads }`: per author and key, `max` and `held` |
| `GET stream` | `authors` (optional, up to 64) | server-sent events: `envelope` (data: an envelope or stub) and `keys` (data: `{ author, statement }`) |
| `GET record` | `author`, `key` (a record key) | `{ envelope }`: the current version at that key, a put or a del; 404 when it holds none |
| `GET blob` | `sha256` (hex) | the bytes |
| `GET index/refs` | `target` (a reference URI), `rel?` (`<Type>.<property>`), `cursor?`, `limit` (default 50, at most 100) | `{ items, cursor? }`: the current envelopes whose record references the target |
| `GET index/counts` | `target` | `{ target, counts }`: per relation, how many current records point at it; a claim, checkable by paging `index/refs` |
| `GET index/search` | `q`, `type?`, `lang?`, `author?`, `cursor?`, `limit` | `{ items, cursor? }`: envelopes; how words match is the holder's own |
| `GET catalog` | `cursor?`, `author?` (the page listing one author) | `{ page }`: a signed catalog page |
| `GET labels` | `subject` (a reference) | `{ labels }`: the labels it published about it, at most 100 |
| `GET guide/search` | `author?`, `type?`, `lang?`, `q?` (at least one of `author`, `type`, `q`), `cursor?`, `limit` (at most 50) | `{ pages, cursor? }`: registries' own signed catalog pages, best coverage first |

### Write doors

Each takes a JSON body, refused unread past its byte limit. A host may set lower limits, never higher ones.

| Door | Who | Body | Answer |
| --- | --- | --- | --- |
| `POST push` (8 MB) | an author's device, to its shelter | `{ request, envelopes, statements? }`: a signed request, up to 64 of the author's own envelopes, up to 16 new statements of its key log; at least one item | `{ accepted, refused }`: ids taken, and `{ id, reason, label? }` for the rest |
| `POST deliver` (1 MB) | anyone, into an author's inbox at its shelter | `{ to, envelope, statements?, pow }`: the recipient's author id, an envelope that references it or is sealed, up to 16 statements of the sender's key log, the work | `{ id }` |
| `POST inbox` (64 KB) | the author, pulling from its shelter | `{ request, cursor?, limit?, ack? }`: a signed request, page size (default 50, at most 100), up to 256 delivery ids it has, which the shelter may then drop | `{ items, cursor? }`: oldest first, each `{ id, received, envelope, statements? }` |
| `POST guide/announce` (16 KB) | anyone, to a guide | `{ url, pow }`: the https address where a holder's doors are mounted, ending in `/` | `{ ok: true }` |

- **Push:** the shelter checks the request (method `POST`, path `push`, itself as holder), merges the statements into
  its copy of the author's key log, then checks each envelope, which must be the requester's own.
- **Deliver:** the shelter accepts only for authors it shelters. It verifies the envelope against the sender's key log,
  from the statements carried or fetched from any holder. With hidden recipients it cannot tell who a sealed envelope
  is for, so it takes any sealed one.
- **Announce:** the guide fetches `<url>catalog` and verifies it itself. The announcement carries no trust, only work.

**Refusals.** Any door may refuse with an HTTP status and `{ error, label?, pow? }`: why, a signed label when the holder
chose to give one, and the work the door wanted when missing work was the reason. Use 400 for a malformed query or
body, 401 for a signed request that fails, 403 for a refusal by policy, 404 for something not held, 413 for a body over
its limit, and 429 for too many requests.

## Signed requests and proof of work

Only an author may push to its shelter or pull its inbox ([src/doors/request.ts](src/doors/request.ts)). The request is a small
statement carried in the body, signed by one of the author's keys in force, for the purpose `request`:

```
request: { v: 3, method, path, holder, author, signer, at, nonce, body }
```

- `path` is the door relative to the mount (`push`, `inbox`), and `holder` is the holder's author id, so a request
  cannot be replayed at another door or another holder.
- `at` must be within five minutes of the holder's clock, and the holder remembers each `nonce` (128 random bits, hex)
  for that long, so it cannot be replayed at the same one.
- `body` is SHA-256 hex over the canonical JSON of the request body as sent, without `request`, so nothing in it can be
  swapped. Defaults are not filled in first.
- The holder checks all of that, that the signer is in force now in the author's key log, and the signature
  (`checkRequest`).

**Proof of work** guards the doors anyone may use (`deliver`, `guide/announce`). The work is a `nonce` (1 to 32 hex
characters) for which SHA-256 over the canonical `{ pow: "intentic-network/3", subject, nonce }` starts with at least
`bits` zero bits. The subject names what it pays for, so it pays for nothing else:

- `deliver`: `{ door: "deliver", holder, to, id }`, with the shelter's author id, the recipient and the envelope id;
- `guide/announce`: `{ door: "announce", holder, url }`, with the guide's author id.

A holder names the bits each door wants, 0 to 32, in its catalog (`pow.deliver`, `pow.announce`).

## Catalogs

A holder is an author too, with a key log of its own. Its catalog says what it holds, paged, each page signed on its
own for the purpose `catalog`, so a guide can hand a single page to a reader ([src/doors/catalog.ts](src/doors/catalog.ts)).

| Page field | Meaning |
| --- | --- |
| `v`, `holder`, `signer`, `at` | `3`, its author id, the key that signed, when |
| `url` | the https address its doors are mounted at, ending in `/` |
| `roles` | some of `shelter`, `registry`, `guide` |
| `types?`, `languages?` | what it keeps; absent for any |
| `pow?` | `{ deliver?, announce? }`: the bits its open doors want |
| `authors` | up to 128 entries: `{ author, keys, types?, languages?, shelter? }`, `keys` being that author's heads here |
| `peers?` | up to 32 https addresses where other holders' doors are mounted (each ending in `/`, each once): the registries it reads from, or a guide's best |
| `page?`, `next?` | this page's cursor (absent on the first) and the next one's (absent on the last) |

A reader checks a page against the holder's key log (`checkCatalogPage`), reads its heads (`catalogHeads`), ranks
holders by coverage, and spot-checks the one it picks. No Merkle tree: a page is a signed claim, and a false one is
caught by asking for the counts it claims.

**Gossip.** `peers` is how a guide that knows one holder finds more, so no single guide or list is where discovery
starts: a guide reads the catalogs of the holders it was told of (its own seed list, an announcement, another page's
`peers`) and follows their `peers` in turn. A peer named there is a lead and nothing more: the guide fetches that
holder's catalog from the holder itself and checks it against the holder's own key log.

## Moderation

A holder may refuse anything (to keep it, serve it, index it, deliver it), at any time, and owes no reason. When it
wants to give one others can quote, it signs a label, for the purpose `label`:

```
{ v: 3, holder, signer, at, subject, value, note? }
```

`subject` is an `inp:` reference (an author, an envelope, a record by key). `value` is a short lowercase word (`spam`,
`illegal`, `impersonation`, `nsfw`, or one of its own). `note` explains it to a person. A holder publishes labels at
`GET labels` and may attach one to a refusal. A label is the holder's opinion: it never makes an envelope invalid, and
each reader chooses whose labels to heed.

## Three ways to carry a sealed record

| Plane | How | Used for |
| --- | --- | --- |
| Public | in envelopes pushed to the author's shelter and held by registries | group posts, private votes, anything that must survive the recipient being offline |
| Inbox | `deliver` to the recipient's shelter, held there until acknowledged | replies and messages meant for one author |
| Direct | today's s2s/2 messages between sandboxes, outside this protocol | contacts, chat, calls: traffic that should not even show as a count |

## The strict log (parked)

[src/merkle.ts](src/merkle.ts) (the RFC 6962 tree), `log-entry.ts`, `log-checkpoint.ts`, `log-verify.ts`,
`log-state.ts`, `log-refs.ts` and `log-wire.ts` are intentic-network/2's strict log: one append-only, host-addressed log
per author, under signed checkpoints, with inclusion and consistency proofs. They are unchanged. The parked ledger
([network-ledger](../network-ledger)) builds on them; the social tier no longer uses them.

## Parked

Kept for later, and not part of this version:

- **The ledger** (intentic-ledger/1): FairShares, personhood and law on one agreed consensus tier, specified in
  [network-ledger](../network-ledger). Only its marker rule (never sealed, never erased) is live here.
- **Witnessing:** co-signed checkpoints, which caught a host showing two readers two histories.
- **FairShares**, and with them paid shelter capacity (Atlas's `RentAction`) and Atlas's ranking of registries by burn.
- **Identity verification:** personhood attestations, and the trust levels (domain, passkey, issuer) beyond the key log.

## What changed from intentic-network/2, and why

| intentic-network/2 | intentic-network/3 | Why |
| --- | --- | --- |
| An author is a host's log (`inp://<host>`) | an author is its genesis key (`inp://<author id>`) with a key log | a host is only a locator; moving or adding a device must not change who you are |
| One RFC 6962 log per author, signed checkpoints, inclusion proofs | each envelope signed on its own, verified with the key log | any envelope verifies alone, so a holder may keep a part of an author and drop the rest |
| One sequence per author | a counter per device key and lane | devices never coordinate; gaps show instead of breaking verification |
| An entry referenced by position and leaf | an envelope by its id; a record by key | the id is the hash of what was signed, valid wherever it is held |
| Erased positions kept in the tree | stubs explained by their eraser | no tree to keep whole |
| Index answers as bundles (entry, proof, checkpoint) | index answers as envelopes | an envelope needs no proof beside it |
| `notify`, a hint to the author's node | `deliver` into the author's inbox at its shelter, behind proof of work | the author may be offline; its shelter is not |
| Consistency proofs and witnesses caught a forked history | duplicate counts flag a cloned key | there is no single history to fork; this version cannot prove an author showed everyone the same set |
| Doors at `/door/intentic.network/v2/` | at `/door/intentic.network/v3/`; the v2 doors kept as `LOG_DOORS` in `log-wire.ts` | a new protocol, the strict log kept for the ledger |

The cost: an hsig/1 signature is 4.7 KB on every envelope, a like included. The owner chose independence of each
envelope over that weight.

## Where it differs from Atlas, and why

The roles, schema.org, post-quantum signatures, sealed envelopes and guide-driven discovery come from Atlas
(`refs/atlas`, DATA-EXCHANGE.md §2). It differs where Atlas's own assessment found weak points:

| Atlas | Here | Why |
| --- | --- | --- |
| A guide's answers are unsigned and rank registries by burn | a guide answers with registries' own signed catalog pages, ranked by coverage, each checked against the registry's key log and spot-checked | Atlas found guide trust "high": a guide could steer every pull; here it can only leave things out |
| A bridge becomes the author of what it imports | foreign content keeps its own proof and is never re-signed | a re-signed copy proves only the bridge; two bridges made duplicates |
| Order by server ingest time; a peer could replay old envelopes and hold back new ones unseen | per-key counters | a held-back envelope shows as a gap any other holder fills |
| One key per identity, with delegated permits | a key log: add, remove by count, s2s rotation, offline recovery | devices come and go; a stolen key is cut off without a clock |
| Most types keep every version side by side | one current version per record key, by signed time and id | Atlas left the choice to each UI |
| Links outside the signed envelope (`linksTo`) | references inside the signed record | a registry could add or remove a reply |
| Requests signed as `method\|ts\|path`; work on every request | a signed request naming the holder, a nonce and the body's digest; work only on open doors | the body and the holder were not covered; authenticated authors need no work |

## Open questions

- **Type-scoped coverage.** Heads count all of an author's public envelopes, so a registry that keeps only some types
  looks incomplete. A catalog entry says which types it keeps, but no count by type exists.
- **A log with no recovery key.** Only the recovery key names its successor, and a log whose genesis names none, not
  even by fingerprint, cannot gain one, since a key that could add a recovery key could win every fork. That leaves a
  sandbox that made its first recovery key after its node wrote the genesis, and the key logs nodes started on
  2026-12-05 before genesis could name a fingerprint (an unreleased build), without recovery: they stay as written, and
  such a sandbox, once recovered, cannot keep its author. A second genesis naming the fingerprint would fork the log at
  place 0, and every reader already holding the first genesis would keep it.
- **A leaked genesis key** can sign a second genesis. Readers that hold the author keep the genesis they hold; a reader
  meeting the author for the first time at a holder that serves the thief's genesis may follow the thief's.
- **A replaced recovery key.** When the owner makes a new recovery key, the daemon keeps no secret of the old one to
  sign a `recovery` statement, so the log goes on naming the old key, and a recovery by the new one is not followed. A
  lost recovery key means no recovery.
- **s2s/1 recovery keys** (`isr1:`) are not read. A sandbox whose recovery key is still s2s/1 has no recovery here until
  it rotates it.
- **A long-lived author** reaches 256 statements. Compacting a key log is open.
- **Clock skew.** A device with a clock ahead wins supersession; how far ahead a holder tolerates is policy.
- **The sealed count** shows one key's sealed volume to anyone holding two of its sealed envelopes.
- **Serving bridged content** in its native form, with its proof: no door yet.
- **`api.identity.open`**, so a sandbox can open sealed records without its key leaving the daemon.
- **Withholding.** A holder can hold back an author's latest counts, and a reader learns of them only from another
  holder.
- **Legal:** who is the controller of copies registries keep, and what an erasure owes them.

## Key files

- [src/key-log.ts](src/key-log.ts): key statements, reading a key log, the conflict rule, s2s rotation.
- [src/envelope.ts](src/envelope.ts): the envelope, its id, verification, erasure stubs.
- [src/heads.ts](src/heads.ts): ranges, heads, coverage, spot checks, duplicate counts.
- [src/doors/node-wire.ts](src/doors/node-wire.ts): every door and its shapes.
- [src/records.ts](src/records.ts): the record shape and the profiles.
- [src/refs.ts](src/refs.ts): reference URIs.

## Commands

```sh
pnpm --filter @intentic/network-protocol test
pnpm --filter @intentic/network-protocol typecheck
```
