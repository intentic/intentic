# network-protocol

intentic-network/2: each author's signed, append-only log of records of any kind, public or sealed to their recipients, references of any kind between them, and what any reader can verify without trusting whoever served them.

```mermaid
flowchart LR
    subgraph A["Author A's node"]
        logA[("log<br/>put · del entries")] --> cpA["signed checkpoint"]
    end
    subgraph B["Author B's node"]
        logB[("log")] --> cpB["signed checkpoint"]
    end
    logB -- "Comment.parentItem =<br/>inp://a/12/leaf" --> logA
    B -- "notify (a hint, no trust)" --> A
    A -- "entries · proofs · catalog" --> I["Index<br/>(type-scoped)"]
    B -- "entries · proofs · catalog" --> I
    I -- "bundles: entry + proof + checkpoint" --> R["Any reader"]
```

This package is the protocol and nothing else: wire shapes, records, references and the checks a reader runs. It holds
no key, does no I/O and knows nothing of sandboxes, so a browser, the daemon, an extension or a standalone indexer run
the same code. A host hands in its signature suite (`CheckpointSigner`, `CheckpointVerifier`) and its transport.

## Where it comes from

It takes what held up from Atlas and from ATProto, and drops what each has had to pay for since (the comparison of
2026-12-04):

- **From Atlas:**
  - schema.org JSON-LD as the vocabulary;
  - records that verify on their own, away from their author's server;
  - discovery by type through each author's `DataCatalog`, so an indexer reads only the types it serves instead of a
    firehose of everything;
  - post-quantum signatures from the start;
  - records encrypted to their recipients, which any node may carry and none can read (now for many recipients, the
    type hidden too if the author wants);
  - any content: an open vocabulary, not a list of allowed types;
  - allocated trust and FairShares, kept for later and rethought (the roadmap below).
- **From ATProto:**
  - each author's history as one ordered structure;
  - record keys, so a record can be edited and deleted;
  - references inside the signed record that pin the exact version (`uri + cid`);
  - an index that computes threads and counts from everyone's records;
  - domain names bound to keys.
- **From Certificate Transparency** (already the network extension's `intentic-network/1`):
  - the log is an RFC 6962 tree, so a host that hides, reorders or rewrites entries is caught by any reader holding
    two of its checkpoints, and witnesses co-sign them.
- **Dropped:**
  - Atlas's links outside the signed envelope (`linksTo`), which let a registry add or remove a reply;
  - Atlas's per-envelope signature, 4.7 KB per like under hsig/1 (an inclusion proof is about 32 bytes per doubling of
    the log);
  - ATProto's full-network relay and its single directory for identities.

## Layers and coupling

| Layer | Where | Knows |
| --- | --- | --- |
| Protocol | this package | records, references, entries, checkpoints, proofs, what an index files a record under, the doors' shapes |
| Node | [network extension](../../_extensions/network) | storage, serving the doors, which entries need a person's yes, following, notifying, indexing |
| Keys and people | the daemon | the identity key set, signing for the extension (`api.identity.sign`), the approvals queue, contacts and messages |

The node reaches the daemon only through the extension API. The daemon never imports the extension. The one planned
coupling is the other way round: the daemon's contacts and messages (`_sandbox/sandbox/src/s2s`) take their identities
and their envelope from this protocol (below).

## Identity

An author is a key set with a signed identity document served at an address, its host or an own domain:
- today, the sandbox's s2s/2 document (`@intentic/sandbox-contract/s2s`), with hsig/1 signing keys, an hkem/1
  encryption key, rotation vouched for by the previous key or the recovery key, and `_intentic.<domain>` TXT records;
- a reader pins the document on first contact and follows rotations by its `prev` chain;
- this package never reads a key: a host's `CheckpointVerifier` closes over the identity it pinned for the address.

## The log

- **Origin** `<address>/intentic.network/2`. A version 1 checkpoint names `<address>/intentic.network`, so the two never
  read as each other.
- **Entry** ([log-entry.ts](src/log-entry.ts)):
  - shape: `{ v: 2, seq, at, op, key, record? | sealed?, erases?, cosign? }`;
  - `put` sets the record at `key`, superseding the one there, whose entry stays (an edit shows as an edit);
  - `del` removes it;
  - `erases` lists earlier positions whose payload the host erases, so they are served as `{ seq, erased: true, leaf }`
    and the tree still verifies. A reader accepts an erased position only when a later entry names it.
- **Leaf** = SHA-256(0x00 ‖ canonical JSON of the entry), every field it was served with included, so a newer writer's
  extra fields are covered. Canonical JSON is RFC 8785's ordering, byte for byte what the s2s layer signs.
- **No signature per entry.** The checkpoint ([log-checkpoint.ts](src/log-checkpoint.ts)) is a C2SP `tlog-checkpoint`
  body (origin, size, base64 root, `published <ISO time>`) with the author's signature over `{ body }` beside it. A
  sandbox signs it as an s2s/2 extension payload of `intentic.network` for `log.checkpoint`.
- **What a person approved:** `entryDigest`, SHA-256 of `{ protocol, op, key, record? | sealed?, erases? }`, which leaves out the
  position and time the log assigns. A host may carry a proof of that approval in `cosign` (the s2s passkey
  co-signature). The protocol treats it as opaque.

## Records

- **Shape** ([records.ts](src/records.ts)): `{ "@context": "https://schema.org", "@type": … }`, at most 64 KB of
  canonical JSON.
- **Profiles** for the types the protocol gives meaning to:

  | Type | Key | Required | References |
  | --- | --- | --- | --- |
  | `SocialMediaPosting` | time id | `text` | `sharedContent` (a quote), `mentions` |
  | `Article`, `BlogPosting` | time id | `headline` | `mentions` |
  | `Comment` | time id | `text`, `parentItem` | `parentItem`, `isPartOf` (the thread's first record) |
  | `LikeAction`, `DislikeAction`, `ShareAction`, `BookmarkAction`, `AgreeAction`, `DisagreeAction`, `VoteAction` | derived from `object` | `object` (a record) | `object` |
  | `EndorseAction` | derived from `object` | `object` (an author or a record) | `object` |
  | `FollowAction` | derived from `object` | `object` (an author) | `object` |
  | `Person` | `self` | `name` | none |
  | `DataCatalog` | `self` | `dataset` (the types the log holds) | none |

- **Open world.** Any other type is a record too (`Legislation`, `Recipe`, `Dataset`, a type of your own):
  carried, hashed, verified and indexed by its relations like the rest. The profiles only add rules for types whose
  meaning the protocol relies on.
- **Size.** A record is at most 64 KB. Anything larger (a video, a scanned statute, a dataset) is a blob the record
  names by hash (below).
- **Profiles only grow.** They gain optional fields only, and every profile keeps fields it does not know.
- **Keys** ([record-key.ts](src/record-key.ts)) are `<Type>/<rkey>`:
  - a 13-character time id for authored work;
  - `self` for what an author has one of;
  - for an action taken once per target, the first 128 bits of SHA-256 over the target's URI, so liking a post twice is
    one key, a changed vote is a put over the first, and an index counts without reading anyone's history.

## References

Written inside the record as `{ "@id": "<uri>" }` ([refs.ts](src/refs.ts)):

| URI | Names |
| --- | --- |
| `inp://<address>` | an author |
| `inp://<address>/<seq>/<leaf hex>` | one entry, exactly (position and leaf hash) |
| `inp://<address>/<Type>/<rkey>` | a record by key, whatever its latest version |
| `at://…` with `cid` beside it | an ATProto record |
| `nostr:<event id>` | a Nostr event |
| `https://…` | a web page |
| `ni:///sha-256;<base64url>` | a blob, by the hash of its bytes (RFC 6920) |

So a comment or a like can be about a post on Bluesky, Nostr or the web as well as one here.

**Relations are open.** Any property holding a reference is a relation, named `<Type>.<property>`
([record-edges.ts](src/record-edges.ts)):

| Relation | Means |
| --- | --- |
| `Comment.parentItem` | a reply |
| `LikeAction.object` | a like |
| `SocialMediaPosting.sharedContent` | a quote |
| `Legislation.legislationChanges` | an amendment |
| `ScholarlyArticle.citation` | a citation |
| `VoteAction.object` | a vote |

The protocol keeps no list of relation names, so a type it has never heard of files its relations too. A reference in
a nested object is filed under the nearest property, so `Legislation.legislationPassedBy.member` reads as
`Legislation.member`. Every index derives the same edges, so two that saw the same entries agree.

## Sealed records

A `put` carries either `record`, readable by all, or `sealed`, readable only by its recipients
([sealed.ts](src/sealed.ts)):

```mermaid
flowchart LR
    R["record"] -- "AES-256-GCM<br/>content key K" --> B["body"]
    K["K"] -- "hkem/1 to Bob" --> W1["slot: enc + wrap"]
    K -- "hkem/1 to Carol" --> W2["slot: enc + wrap"]
    B & W1 & W2 --> S["sealed: { suite, recipients, nonce, body }"]
    S --> L[("Alice's public log")] --> N["any node relays it"]
    N --> Bob["Bob opens it"]
    N --> X["everyone else: ciphertext"]
```

- **KEM-DEM:** a fresh content key encrypts the record, and each recipient's slot wraps that key with a one-time key
  from the host's hkem/1 (X25519 and ML-KEM-1024, both required). Up to 64 recipients. A larger group gets a group key
  sealed to its members once, and records are sealed to the group.
- **Bound to its place:** the body and every slot are bound to `{ protocol, author, key }`, so a sealed record copied
  into another log, or to another key, does not open.
- **Hiding the recipient:** a slot may carry `to`, a 128-bit hint from the recipient's public key, which lets the
  recipient find its slot at once. Anyone holding that public key can compute it too. Leave it out and the recipient
  tries the slots instead.
- **Hiding the type:** under `Sealed/<rkey>` only recipients learn what the record is. Under any other key the type is
  public and the opened record must match it, including the once-per-target rule, so a sealed vote is still one vote.
- **Still public:** that the author wrote something, when, how big, and to how many.
- **Keys:** the protocol never holds them. A host hands in `SealKem` and `OpenKem`. In a sandbox the private key stays
  in the daemon, so opening needs an `api.identity.open` door beside `api.identity.sign` (not built yet).

## Blobs

- A blob is bytes of any size, named by `ni:///sha-256;…`, the SHA-256 of its bytes. A record points at one with a
  media object's `contentUrl` (with `contentSize` and `encodingFormat`) or as a reference.
- Any node may hold and serve it (`GET blob?sha256=`), and a reader checks it by hashing what it receives.
- A private file is encrypted before it is hashed, and the key travels inside a sealed record, so a node that relays
  both can read neither.

## What a reader verifies

All in [log-verify.ts](src/log-verify.ts), with no I/O:

- **A range** (`checkRange`): every entry well formed, at its position, and its record fitting its key and profile;
  every erased position named by a later entry, and none of them a consensus-tier entry the reader can see or kept
  (below, Roadmap); the leaves already held plus these hashing to the checkpoint's root.
  The result also lists the positions erased since, which the reader drops from its copy.
- **One record** (`checkBundle`): checkpoint, entry and inclusion proof. This is what an index hands out, so a search
  result or a member of a count verifies without fetching the author's log.
- **Growth** (`checkAppend`): the newer checkpoint's tree extends the older one's. Both are signed, so a failure is
  evidence of equivocation, which the reader keeps and a witness refuses to co-sign.

None of this says the content is true, or that an author showed every reader the same log. Witnesses answer the
second, as in version 1.

## Doors

What a node serves, relative to where its host mounts it ([node-wire.ts](src/node-wire.ts)). A sandbox mounts it at
`/door/intentic.network/v2/`.

| Door | Role | Answer |
| --- | --- | --- |
| `GET log/checkpoint` | log | the latest checkpoint |
| `GET log/entries?start=&end=` | log | at most 256 served entries |
| `GET log/proof/inclusion?index=&size=`, `GET log/proof/consistency?from=&to=` | log | base64 hashes |
| `GET log/stream` | log | server-sent `checkpoint` events as the log grows |
| `GET record?key=` | log | the record now at a key, as a bundle |
| `GET blob?sha256=` | log | a blob's bytes, checked by hashing |
| `POST notify` | log | `{ from, seq, leaf }`: "an entry of mine references a record of yours" |
| `GET index/refs?target=&rel=` | index | bundles referencing a target, paged; `rel` is `<Type>.<property>` |
| `GET index/counts?target=` | index | counts per relation: the index's claim, checkable by paging `refs` |
| `GET index/search?q=&type=&lang=` | index | bundles, paged |

`notify` follows Webmention. It carries no trust: the receiver fetches the entry with its proof from the sender's own
log, and keeps it only if it verifies and does reference one of the receiver's records. Threads therefore gather at the
post's own author, who can show and moderate them without any global index. Indexes are for discovery and search
across authors, scoped by the record types in each author's catalog. An index can leave things out but cannot invent
them.

## Two ways to carry a sealed record

A sealed record looks the same however it travels:

| Plane | How | Used for |
| --- | --- | --- |
| Log | in the author's public log, relayed and mirrored by any node, fetched by the recipient or pushed with `notify` | messages that must survive the recipient being offline, group posts, private votes |
| Direct | point to point to the recipient's inbox (today's s2s/2 envelope, sealed and signed the same way) | contacts, chat, calls: traffic that should not even show in a log |

The direct plane is where the protocol and the sandbox meet. The plan:
- the identity document and the envelope move from `@intentic/sandbox-contract/s2s` into this package;
- the daemon's contacts and messages import them from here;
- a contact becomes an author whose identity both sides pinned, which a mutual `FollowAction` can announce.

## Roadmap: trust, protection, economy, governance

Not built. These are the layers the protocol is shaped to carry, each made of records in logs. Trust, protection and
rankings are recomputed by anyone from public records, each index by its own published method. Money and law are
different: a balance or a tally that two readers compute differently is worthless, so FairShares, personhood and
governance live on one agreed **consensus tier**, specified in [network-ledger](../network-ledger) (intentic-ledger/1):
the same records in the same logs, certified by witnesses and closed once a day, with no blockchain.

```mermaid
flowchart BT
    L1["Logs: signed, ordered, witnessed"] --> L2["Personhood<br/>verifier attestations (consensus tier)"]
    L2 --> L3["Allocated trust<br/>TrustAllocation records, per topic"]
    L3 --> L4["Protection<br/>postage priced by trust"]
    L2 --> L5["FairShares<br/>issued to verified people, decaying (consensus tier)"]
    L5 --> L6["Loudness<br/>burns rank reach (consensus tier)"]
    L5 --> L7["Governance<br/>Legislation + VoteAction (consensus tier)"]
```

| Layer | As records | Doing better than Atlas |
| --- | --- | --- |
| Personhood | a listed verifier's `PersonhoodAttestation` that a fresh key is one person, unique per namespace and era, with no personal data | the verifier list is law, not each reader's pick; the v1 trust levels (key, domain, passkey, issuer) carry over for everything else |
| Allocated trust | each identity spreads its weight over others and topics | computed by any index from public records; the ranking method is the index's, and it can be inspected |
| Protection | postage on what costs someone else: notify, storage, indexing | priced by the sender's trust: proof of work for strangers today, near free for trusted senders |
| FairShares | issued at every close to verified unique people, decaying; spent by `BurnAction`, and by `MoneyTransfer` once a law turns transfers on | Atlas pays every key and applies transfers with no balance check; here a debit is certified only if the agreed balance covers it, in integer arithmetic |
| Loudness | a `BurnAction` destroys shares and credits a burn score, which can never be spent, to the work and its registry | every promoted item shows who paid and how much; everyone reads the same burn totals |
| Governance | `Legislation` for parameters, verifiers and upgrades; `VoteAction`, one verified person one vote | one rule set per ledger, changed only by passing a law; a community that disagrees forks to a new genesis |

**Why a currency needs the consensus tier.** An author's log has one order, but a log alone cannot stop its author
from showing two readers two histories, and a balance needs every incoming credit, from every log. So consensus-tier
entries are certified: witnesses worth more than two thirds of the epoch's weight each sign that the entry is the next
one in its account's chain and that the agreed balance covers it, and no honest witness signs two entries at one
height. Two quorums share an honest witness, so two conflicting entries are never both certified (FastPay, Zef and
Linera do the same). Once a day the witnesses close the epoch: they agree, by a round of Tendermint, on one state root
holding every balance, burn score, tally and witness weight, which any light client checks against their signatures.
The [network-ledger README](../network-ledger/README.md) is the spec.

**Consensus-tier records are never sealed or erased.** A record whose `additionalType` is `intentic-ledger/1` is a
ledger entry: `sealRecord` refuses to seal one, `openSealed` refuses one found sealed, and `checkRange` and
`checkErasures` refuse an entry whose `erases` names one ([log-verify.ts](src/log-verify.ts)). A `del` of its key
hides it from the social tier and undoes nothing on the ledger. Its profiles allow no free text, so nothing personal
lands where it cannot be erased.

**Still open:**
- **People without a sandbox:** a key set of their own, or an identity a host serves for them, as a PDS hosts an
  ATProto account.
- **Personhood keys without a sandbox:** a personhood key is held by the person's own client, never by a sandbox
  (network-ledger, Personhood); which clients hold one is open.
- **Moving identity and envelopes** into this package (above).

## Key files

- [src/log-entry.ts](src/log-entry.ts): entries, the leaf, and what a person approves.
- [src/log-checkpoint.ts](src/log-checkpoint.ts): checkpoints, and the signer and verifier a host hands in.
- [src/log-verify.ts](src/log-verify.ts): ranges, single records and growth, checked.
- [src/records.ts](src/records.ts): the record shape and the profiles.
- [src/refs.ts](src/refs.ts): reference URIs.
- [src/record-key.ts](src/record-key.ts): record keys and the three kinds of rkey.
- [src/record-edges.ts](src/record-edges.ts): what an index files a record under.
- [src/sealed.ts](src/sealed.ts): sealing a record to its recipients, and opening it.
- [src/node-wire.ts](src/node-wire.ts): the doors and their shapes.
- [src/merkle.ts](src/merkle.ts): the RFC 6962 tree, shared with version 1.

## Commands

```sh
pnpm --filter @intentic/network-protocol test
pnpm --filter @intentic/network-protocol typecheck
```
