# network-protocol

intentic-network/2: each author's signed, append-only log of schema.org records, strong references between records, and what any reader can verify without trusting whoever served them.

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
  - private messages as sealed envelopes, carried on the direct plane below rather than in a public log.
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
  - shape: `{ v: 2, seq, at, op, key, record?, erases?, cosign? }`;
  - `put` sets the record at `key`, superseding the one there, whose entry stays (an edit shows as an edit);
  - `del` removes it;
  - `erases` lists earlier positions whose payload the host erases, so they are served as `{ seq, erased: true, leaf }`
    and the tree still verifies. A reader accepts an erased position only when a later entry names it.
- **Leaf** = SHA-256(0x00 ‖ canonical JSON of the entry), every field it was served with included, so a newer writer's
  extra fields are covered. Canonical JSON is RFC 8785's ordering, byte for byte what the s2s layer signs.
- **No signature per entry.** The checkpoint ([log-checkpoint.ts](src/log-checkpoint.ts)) is a C2SP `tlog-checkpoint`
  body (origin, size, base64 root, `published <ISO time>`) with the author's signature over `{ body }` beside it. A
  sandbox signs it as an s2s/2 extension payload of `intentic.network` for `log.checkpoint`.
- **What a person approved:** `entryDigest`, SHA-256 of `{ protocol, op, key, record?, erases? }`, which leaves out the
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
  | `LikeAction`, `ShareAction` | derived from `object` | `object` | `object` |
  | `FollowAction` | derived from `object` | `object` (an author) | `object` |
  | `Person` | `self` | `name` | none |
  | `DataCatalog` | `self` | `dataset` (the types the log holds) | none |

- **Open world.** Any other type is still a record: carried, hashed and verified, and stored unread by an index that
  does not know it.
- **Profiles only grow.** They gain optional fields only, and every profile keeps fields it does not know.
- **Keys** ([record-key.ts](src/record-key.ts)) are `<Type>/<rkey>`:
  - a 13-character time id for authored work;
  - `self` for what an author has one of;
  - for an action taken once per target, the first 128 bits of SHA-256 over the target's URI, so liking a post twice is
    one key, and an index counts likes without reading anyone's history.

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

So a comment or a like can be about a post on Bluesky, Nostr or the web as well as one here. An index files every record
under its edges ([record-edges.ts](src/record-edges.ts)): `reply`, `thread`, `like`, `share`, `follow`, `quote`,
`mention`, each to the target's URI. Every index derives the same edges, so two that saw the same entries agree.

## What a reader verifies

All in [log-verify.ts](src/log-verify.ts), with no I/O:

- **A range** (`checkRange`): every entry well formed, at its position, and its record fitting its key and profile;
  every erased position named by a later entry; the leaves already held plus these hashing to the checkpoint's root.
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
| `POST notify` | log | `{ from, seq, leaf }`: "an entry of mine references a record of yours" |
| `GET index/refs?target=&rel=` | index | bundles referencing a target, paged |
| `GET index/counts?target=` | index | per-rel counts: the index's claim, checkable by paging `refs` |
| `GET index/search?q=&type=&lang=` | index | bundles, paged |

`notify` follows Webmention. It carries no trust: the receiver fetches the entry with its proof from the sender's own
log, and keeps it only if it verifies and does reference one of the receiver's records. Threads therefore gather at the
post's own author, who can show and moderate them without any global index. Indexes are for discovery and search
across authors, scoped by the record types in each author's catalog. An index can leave things out but cannot invent
them.

## The direct plane: contacts and messages

The log is public by design and never carries private records: an encrypted record in a public log still says who
wrote to whom, when and how much. Private traffic goes point to point:
- carried in today's s2s/2 envelope, sealed to the recipient's hkem/1 key and signed with the sender's hsig/1 key,
  delivered to the recipient's inbox, which the daemon keeps;
- this is the one place the protocol and the sandbox meet;
- the plan: the identity document and the envelope primitives move from `@intentic/sandbox-contract/s2s` into this
  package, the daemon's contacts and messages import them from here, and a contact is an author whose identity both
  sides pinned (a mutual `FollowAction` can announce it). Until then this package names identities by address and
  fingerprint only.

## Not yet

- **People without a sandbox.** An author today is a sandbox. A person would need a key set of their own, or an identity
  document a host serves for them, as a PDS hosts an ATProto account.
- **Abuse.** No economics: the notify door relies on the host's rate limits and proof of work, and on the receiver
  verifying everything. Atlas's FairShares would need issuance tied to something scarce first.
- **The move of identity and envelopes** into this package (above).

## Key files

- [src/log-entry.ts](src/log-entry.ts): entries, the leaf, and what a person approves.
- [src/log-checkpoint.ts](src/log-checkpoint.ts): checkpoints, and the signer and verifier a host hands in.
- [src/log-verify.ts](src/log-verify.ts): ranges, single records and growth, checked.
- [src/records.ts](src/records.ts): the record shape and the profiles.
- [src/refs.ts](src/refs.ts): reference URIs.
- [src/record-key.ts](src/record-key.ts): record keys and the three kinds of rkey.
- [src/record-edges.ts](src/record-edges.ts): what an index files a record under.
- [src/node-wire.ts](src/node-wire.ts): the doors and their shapes.
- [src/merkle.ts](src/merkle.ts): the RFC 6962 tree, shared with version 1.

## Commands

```sh
pnpm --filter @intentic/network-protocol test
pnpm --filter @intentic/network-protocol typecheck
```
