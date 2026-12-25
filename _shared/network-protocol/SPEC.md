# network-protocol

intentic-network/4: authors named by the hash of their inception statement, each record carried in a thin envelope one of the author's devices signed on its own, what a record replaces or deletes read from the record itself, and the doors through which shelters, registries and guides hold and find them, every answer checkable with nothing but the author's key set.

```dag
{ "title": "Who holds what", "direction": "LR",
  "nodes": [{ "id": "device", "label": "Author's device", "note": "signs envelopes and key statements", "accent": "1" },
            { "id": "shelter", "label": "Shelter", "note": "write target and inbox", "accent": "2" },
            { "id": "registry", "label": "Registry", "note": "holds, indexes, signs a catalog", "accent": "3" },
            { "id": "guide", "label": "Guide", "note": "indexes registries' catalogs", "accent": "4" },
            { "id": "reader", "label": "Any reader", "note": "verifies with the key set", "accent": "5" }],
  "edges": [{ "from": "device", "to": "shelter" }, { "from": "shelter", "to": "registry" },
            { "from": "registry", "to": "guide", "dashed": true }, { "from": "guide", "to": "reader", "dashed": true },
            { "from": "registry", "to": "reader" }, { "from": "shelter", "to": "reader" }] }
```

This document is the normative specification. The package holds the pure part every implementation shares: zod schemas
for every shape, the bytes each signature covers, and the checks a reader runs. It holds no key, does no I/O and knows
nothing of sandboxes, so a browser, the daemon, an extension or a standalone registry run the same code. A host hands in
a `SuiteVerifier` (the signature suite's verify) and, to write, a `PayloadSigner`; in a sandbox the signer is
`api.identity.sign`.

The network extension's node ([_extensions/network](../../_extensions/network)) is a host of this package, and its only one.

## Encoding

- **Canonical JSON** is RFC 8785 (`canonicalBytes` in [src/bytes.ts](src/bytes.ts)): keys sorted at every depth, no
  whitespace, one spelling per number. Every hash and every signature here is over canonical JSON.
- **Keys and signatures** travel as base64url without padding. Hashes are lowercase hex. Base32 is RFC 4648's,
  lowercase, without padding.
- **Times** are `YYYY-MM-DDTHH:MM:SS.sssZ` exactly (UTC, milliseconds), so they order as strings.
- **Unknown fields are kept.** Every signed object (envelope head, key statement, request, catalog page, label, device
  key) accepts fields this version does not know, at every depth (a removal, a vouch, a head), and they are
  inside what was signed. A reader never drops them, or the signature and the id stop matching.

## Identity

**An author is the hash of the statement that started it. A host is only a locator.** Moving to another host, adding a
laptop, or replacing every key never changes who an author is.

- **Key id:** `ik` + base32(SHA-256(`"intentic-network/4 key hsig/1\n"` ‖ the raw hsig/1 public key)). That is 54
  characters of `a-z2-7`, so it fits a URI authority and a DNS label.
- **Author id:** `ia` + base32(SHA-256(`"intentic-network/4 author\n"` ‖ the canonical JSON of the author's inception
  statement, without its signature)), 54 characters too. It never changes, whatever keys come and go later. An author
  is written `inp://<author id>`. The two prefixes keep an author from being read as a key: in intentic-network/3 the
  author id was its first key's id, so the same key signing a second first statement made two logs for one author. Now
  a second inception is simply another author.
- **Device key:** `{ hsig, hkem?, sandbox?, name? }`. `hsig` is the hsig/1 public key it signs with (Ed25519 and
  ML-DSA-87, 2624 bytes). `hkem` is the hkem/1 public key a sealed record reaches it under (X25519 and ML-KEM-1024,
  1600 bytes). `sandbox` is the s2s sandbox id when the device is a sandbox. `name` is what a person calls it.
- **Recovery key:** `{ hsigRoot }`, an hsig-root/1 public key (SLH-DSA, 96 bytes): the s2s/2 recovery key, kept
  offline. Nothing routine needs it. An inception may name it by its s2s/2 fingerprint instead, `isr2:` +
  base32(SHA-256(canonical `{ hsigRoot }`)), since that is all a sandbox's identity document publishes of it.
- **For a sandbox,** the inception key is its current s2s/2 hsig/1 key. s2s/1 keys sign nothing in this version.

### What every signature covers

Every signature in intentic-network/4 is the one a sandbox already makes for an extension:

```
api.identity.sign(purpose, payload)
  suite:   hsig/1, under the suite domain "s2s/2:ext"
  message: "ext:intentic.network/<purpose>\n" ‖ canonical JSON of payload
```

| Purpose | Payload | Signed by |
| --- | --- | --- |
| `envelope` | the envelope's `head` | a device key |
| `key-set` | a key statement's `statement` | the device key the statement names as its signer, or the recovery key |
| `key-accept` | `{ v: 4, author, key, parent }` | a device key, accepting the parent that adds it |
| `request` | a signed request's `request` | a device key in force |
| `catalog` | a catalog page | one of the holder's device keys in force |
| `label` | a label | one of the holder's device keys in force |

The recovery key signs the same message under hsig-root/1 with the same suite domain, offline. Signatures are 4691
bytes (hsig/1) or 29856 bytes (hsig-root/1). The code is in [src/author-id.ts](src/author-id.ts).

## The key set

An author's keys are a **set of signed statements** ([src/keys/key-statement.ts](src/keys/key-statement.ts),
[src/keys/key-set.ts](src/keys/key-set.ts)). No statement names the one before it and none has a place. They are read in
whatever order they arrive, from any holders, and two readers holding the same statements read the same state. Nobody
vouches for them but the keys themselves.

```dag
{ "title": "Who may remove whom", "direction": "TB",
  "nodes": [{ "id": "recovery", "label": "Recovery key", "note": "offline, removes any key", "accent": "5" },
            { "id": "root", "label": "Inception key", "note": "the root", "accent": "1" },
            { "id": "top", "label": "A key the recovery key brought in", "note": "at the top, under nothing", "accent": "1" },
            { "id": "laptop", "label": "Laptop", "note": "added by the root", "accent": "2" },
            { "id": "laptop2", "label": "Laptop, rotated", "note": "handover: the laptop's place", "accent": "2" },
            { "id": "phone", "label": "Phone", "note": "added by the laptop", "accent": "3" }],
  "edges": [{ "from": "recovery", "to": "root", "dashed": true }, { "from": "recovery", "to": "top", "dashed": true },
            { "from": "root", "to": "laptop" }, { "from": "laptop", "to": "laptop2", "dashed": true },
            { "from": "laptop2", "to": "phone" }] }
```

Authority runs down the figure only. The rotated laptop stands where the laptop stood, so the phone is below it now.

### Why a set and not a chain

intentic-network/3 kept the statements as a chain, each naming the one before it. Four things broke on that:

| In the chain | In the set |
| --- | --- |
| Two statements claiming one place were settled by the lower id, which a signer can pick by trying signing times, and any key in force could remove any other | there are no places to fight over, and a key removes only itself and the keys below it |
| A leaked first key could sign a second genesis, and readers had to keep "the genesis they hold" | the author id is the hash of the inception, so a second inception is another author |
| A push carried 16 statements, so a longer log could not reach a node that held none of it | a key is verified from its inception and the statements on its way in, at most 32, however large the set |
| Two s2s rotations between two writes left a key that no statement could bring in | each rotation is a statement of its own, signed by its own successor, and they resolve in any order |

### Statements

A statement travels as `{ statement, sig }`. Its id is SHA-256 hex over `"intentic-network/4 statement\n"` ‖ the
canonical JSON of `statement`. The signature is left out: hsig/1 signs anew every time, so one statement signed twice
is one statement, and nobody can try signatures to choose an id.

| Field | Meaning |
| --- | --- |
| `v` | `4` |
| `author` | the author id. Absent in an inception, whose hash it is |
| `signer` | the key id that signed it, or `"recovery"`. Absent in an inception, which its `key` signs |
| `n` | the signer's own count of its statements, from 1. Absent in an inception and a handover |
| `recoveryKey` | the recovery key that signed it, present exactly when `signer` is `"recovery"` |
| `at` | when it was signed: shown to people, never used to decide anything |
| `op` | one of the six below |

| `op` | Adds | Who signs |
| --- | --- | --- |
| `inception` | `key` (a device key), `recovery?` (a recovery key, or only its `isr2:` fingerprint) | the key itself |
| `add` | `key` (a device key), `accept` | the key that becomes its parent, or the recovery key |
| `remove` | `key` (a key id), `upTo`, `sealedUpTo`, `keysUpTo`, `keeps?` | the key itself, a key above it, or the recovery key |
| `handover` | `key` (with `hkem` and `sandbox`), `vouch`, `retires?`, `removes?` | the key it brings in |
| `recovery` | `recovery` (the next recovery key), `keeps?` | the recovery key |
| `annul` | `statements` (1 to 64 statement ids) | the recovery key |

**Counts.** A device key counts three lanes of its own: its public envelopes, its sealed envelopes, and its statements
here (`n`). The recovery key counts its statements. A count belongs to one signer, so two keys never compete for one.

**Consent.** `accept` is the added key's own signature, for the purpose `key-accept`, over
`{ v: 4, author, key: <its key id>, parent: <the signer's key id, or "recovery"> }`. Without it any key could be hung
under a parent of someone else's choosing, which could then remove it.

### The tree

- The inception key is the root. A key an `add` brings in hangs under the key that signed the add. A key the recovery
  key brings in sits at the top, beside the root, under nothing.
- A handover puts the successor in the place of the key that vouched for it: the same parent, and everything that was
  below the old key is below the successor.
- A key may add keys below itself, and remove itself and any key below it. The recovery key may remove any key.
- So no key removes a key above it or beside it, two keys can never remove each other, and nothing is settled by
  comparing ids or the times a device signed. The one clock ever consulted is the recovery key's own, between two
  recoveries (below).
- **Ways in.** A key's ways in are the statements that would bring it in: the inception it signed, the adds that name
  it (each carrying its `accept`), the handovers it signed. A way in stands only when what signed it stands. An add
  stands when its parent is in the tree and the add stands under that parent's own bounds and `keeps` (below), or when
  the recovery key signed it on its line. A handover stands when the key that vouched is in the tree, or the vouch is
  the recovery key's. A way in naming a parent or a voucher the tree does not hold never counts: a key's own signature
  can name a parent, never make one.
- **Nearest wins.** The tree is settled from the top in layers. The inception key and the keys the recovery key brought
  in are at depth 0. An add brings its key in one deeper than its parent. A handover brings its successor in at the
  depth of the key it replaces, with that key's parent, one step further along that key's line. A key stands at its
  nearest standing way in: the lowest depth, then the fewest steps. Ways in further away are ignored: they never move
  the key, never void it, and never make it two places. A way in signed by the key itself, or by a key below it, is
  further away by construction, so a cycle changes nothing.
- **One place.** Two standing ways in at the nearest distance that name different places (under two parents, after
  two keys, or one of each) leave the key no place: it signed itself into two at once. A key added twice by one parent
  is in one place.
- **Settled from the top.** Each distance is settled only after every nearer one, and a depth's keys have their bounds
  and `keeps` settled, and so which of their statements stand, before the next depth is read. What a key keeps comes
  only from the recovery key, the keys above it (all nearer the top), its own removal and the handover it vouched for,
  so nothing a key below it signs changes where it stands or what it keeps.
- **Path.** A key counts only if it can be verified from the inception in at most 32 statements (`KEY_PATH_MAX`): the
  inception, the statement that brought in each key above it, every handover on the way, and for a key the recovery
  key brought in, the `recovery` statements that lead to that recovery key. A statement that would bring a key in
  further than that is void, and is no way in that stands.

### Leaving

A key leaves by a `remove`, or by the handover that takes its place. Either states the last count it keeps on each
lane: `upTo` (public envelopes), `sealedUpTo` (sealed ones) and `keysUpTo` (its statements here). Whatever it signed
above them is void. A stolen key's later work is cut off by count, not by a clock it could lie about.

- **Grants fall with the count.** An `add` the key signed above `keysUpTo` never counts, so a key its thief added is
  gone with it. What it signed up to `keysUpTo` stands: the keys it added stay in force, in their places.
- **The lowest count holds.** A key removed more than once keeps the lowest count named on each lane. Removing only
  takes away, and no statement brings a removed key back.
- **A key removing itself** keeps its own statements at least up to that removal (`keysUpTo` is its `n` or more) and
  names no `keeps`. That retires a key. It does not cut off a stolen one, whose thief signs as well as its owner.
- **`keeps`.** A removal by a key above, or by the recovery key, may list up to 256 statement ids. Then, of the
  statements the removed key signed and the handovers it vouched for, only the listed ones count. Of its ways in (the
  adds it accepted, the handovers it signed), the listed ones count, or all of them when none is listed. For a way in,
  the removals read are the recovery key's and those of the keys above the place that way in names, so a key that
  signed its way into two places is settled by the recovery key or a key above both, never by the keys of one side
  alone. Where several removals list `keeps`, only what every one of them lists counts.

**Remove a stolen key with `keeps`.** Counts alone leave its thief two moves: a second statement at a count the key
already used, which voids both (below), and a handover of the key's place, which carries no count. A removal listing
what the remover trusts leaves neither. `signedBy(set, key)` lists what a set rests on for one key. New ways in leave
the thief nothing either. An accept naming a parent nobody brought in, a handover vouched by a key outside the set, a
key the stolen one adds and is then added under: none of them stands, since its parent or voucher is not in the tree,
or the key the thief added was cut off with everything else the stolen key signed. One that stood would still be
further from the top than the key's own way in, and ignored. Moving the key, or leaving it two places, takes another
key's signature: an add of it, or a vouch for it, by a key in the tree as near the top as its own way in.

### Signing against itself

Three things a key can do only by signing twice, each voided on both sides and each flagged (`state.flagged`):

- **Two statements at one count.** Both are void. The signer's other counts are untouched.
- **Two handovers.** A key hands its place over once. Handovers out of one key to two successors are both void, and
  the key keeps its place.
- **Two places at once.** A key whose nearest standing ways in name two places holds none. A way in further from the
  top, or one whose signer does not stand, never counts against it.

A flag is a sign of a copied or stolen key. Nothing guesses which statement came first. The repair comes from above:
a key above, or the recovery key, removes the key and lists what to keep, or the recovery key annuls a statement.

### The recovery key

- The inception names it, by key or by fingerprint. An inception that names none starts an author that never has one:
  no statement adds a recovery key.
- Every statement it signs carries the key (`recoveryKey`). The fingerprint is the hash of the key, so a set that knows
  only the fingerprint checks such a statement with nothing else in hand.
- It adds keys at the top, removes any key, annuls statements, and names its successor.
- **Naming a successor.** A recovery key's line ends at the lowest count at which it signed a `recovery` statement.
  Whatever it signed above that count is void. Of the handovers it vouched for, only those the statement lists in
  `keeps` still count (`recoveryHandovers(set)` lists the ones a set rests on), because a vouch carries no count. When
  that statement stands, the key it names is the recovery key from then on.
- **No successor.** When that statement does not stand, because its count was signed twice or it names a key the
  author had before, the author has no recovery key from there on. Nothing can say which of two successors was meant,
  so neither is.
- **`annul`** names statements device keys signed (adds, removes, handovers). They are read as absent, for good: an
  annul cannot be annulled, and neither can anything else the recovery key signed.

### Reading a set

`checkKeySet(author, statements, verify)` takes up to 4096 statements in any order, from any number of holders:

1. Parse each one, give it its id, and fold copies together: one statement may come under several signatures, and
   each copy is tried, so a copy whose signature verifies is the one kept. Set aside other authors' statements.
2. Find the inception: the statement whose hash is the author id. It must verify under the key it names. Reading fails
   only here, when no inception of the author verifies.
3. Read the recovery key's line: which recovery keys the author has had, and what each signed that stands.
4. Leave out the statements an annul names.
5. Check what stands by itself: each handover's vouch and signature, each add's `accept`. These are the ways in.
6. Settle the tree from the top, a distance at a time (The tree, above). Depth 0 first: the inception and the
   recovery key's ways in. Within a depth, step by step: the handovers out of the keys placed at one step (those the
   key's `keeps` and its successor's removals leave, to one successor, of the key's own sandbox) are the ways in at
   the next. At each distance, a key not yet placed stands at its ways in there, unless they name two places. Then, for
   each key of the depth: what it keeps (removals by the recovery key and by keys above it, the handover that took its
   place), then which of its statements stand (one a count, read upwards, up to `keysUpTo`). Their adds are the ways
   into the next depth. A key is settled only after every key above it, since only those and the recovery key can
   change what it signed.

It answers with the state, the statements the state rests on (`used`, each after the ones it rests on, the inception
first, each under a signature that verified), and every other statement with why it was left out and, when one of its
copies verified, that copy (`copy`):

| Kind | Meaning | A holder |
| --- | --- | --- |
| `invalid` | malformed, another author's, or a signature in it does not verify | never keeps it |
| `pending` | nothing could check it yet: the key that signed or vouched is not in the set | may keep it while it has room, since it counts once the rest arrives |
| `void` | it verifies, and a rule above voids it | keeps it: it is evidence, and what voided it may itself be annulled |

### Serving and carrying a set

- **`GET keys?author=&cursor=`** serves the set a page at a time, 64 statements a page, in the order of `used` and
  then the void ones. A `cursor` in the answer means there is more. A reader pages to the end and reads the union of
  what its holders served.
- **A holder keeps one copy of each statement:** the one `checkKeySet` verified, or, when nothing could check it yet,
  the copy it held already. An id leaves the signature out, so a holder can serve a statement under a signature that
  does not verify; such a copy never replaces one that verified, and one that verified replaces it.
- **A holder keeps at most 1024 statements for one author** (`KEY_SET_MAX`), never an `invalid` one. Over that it
  drops void statements first, then by authority: a recovery key's statements are kept before any device key's, a
  statement by a key nearer the inception before one by a key below it, and of one signer's the lower counts first. So
  the removal that ends a flood of statements by one key always has room ahead of the flood.
- **A push, a delivery and an inbox item carry at most 32 statements** (`STATEMENTS_CARRIED_MAX`, about 20 KB each).
  `ancestryOf(set, signer)` gives the ones that matter to a node that holds none: the inception and the signer's way
  in. Read alone they bring the signer in. They cannot show that the signer was not removed since, so a holder merges
  them into what it has and reads the whole.
- **Read from more than one holder.** A holder can serve a stale set, leaving out a removal so a removed key still
  looks in force, or one of two statements at a count so neither looks void. It cannot invent statements. A reader
  that cares merges what several holders serve, and the author's shelter (its stream sends new statements as they
  arrive).

### Rotation through s2s

A sandbox rotates its s2s/2 key set on its own, and afterwards `api.identity.sign` signs with the new key only. The
new identity document carries `prev`, the old key set's vouch for its successor (or the recovery key's). The node
wraps that vouch, exactly as the daemon made it, in a `handover` statement signed by the new key (`vouchFromDocument`
gives the inputs). A reader accepts it when:

- the vouch's fingerprint is s2s/2's over the keys it shows: `isk2:` + base32(SHA-256(canonical `{ hsig, hkem }`)) for
  a key set, `isr2:` + base32(SHA-256(canonical `{ hsigRoot }`)) for a recovery key.
- its signature verifies over canonical `{ sandbox, successor, by, fingerprint, at }` under the suite domain
  `s2s/2:identity-prev`, where `successor` is the new key set's `isk2:` fingerprint, so a vouch cannot be lifted into
  a handover for another key.
- the statement is signed by the key it brings in.
- the key that vouched is a key of this set, recorded with the same `sandbox` when it recorded one, or one of the
  author's recovery keys, matched by fingerprint.

**Vouched by the old key,** the successor takes the old key's place, and the handover says what the old key keeps
(`retires`, the three counts). A handover carries no count of its own: it is how its signer enters, and a count could
only be used to cut it off. So removing the old key afterwards does not undo the handover, and a chain of rotations
resolves in whatever order its handovers arrive: a later one waits as `pending` until the ones before it are there.
The successor may sign the handover again with lower counts, and the lowest hold.

**Vouched by the recovery key,** the successor comes in at the top, and the handover may list the sandbox's earlier
keys in `removes` (1 to 8, each with its three counts). Those removals carry the recovery key's authority, for keys
recorded with the same `sandbox` only, and only for earlier ones: they reach no key that came in under a recovery the
recovery key vouched for at the same time or later (the vouch's `at`, which the recovery key signed). The successor
signs the handover, so without that the key of an older recovery, once stolen, could sign its handover again and
remove the key of a newer one.

So no rotation ever needs the old key to sign anything new, and none orphans the author, a recovery included when the
inception named the recovery key or its fingerprint.

### Keys in force

- **By count, for envelopes.** `keyStatus(state, signer, lane, n)` says whether something a key signed at count `n` on
  a lane stands: `ok`, `void` (the key left with a lower count) or `unknown` (the set brings in no such key).
- **Now, for requests, catalogs and labels.** `keyInForce`: brought in, and neither removed nor replaced.
- **At a time, for display.** `keysInForceAt` uses the signed times of the statements that brought each key in and took
  it out. A signed time is only the signer's word, so nothing is accepted or refused by it.

### Locators

A host is a locator for an author when it can show the author's key set, and a reader trusts it as one when:

- **For a node's own author:** the node's catalog (`GET catalog`) names its author id as `holder`, the node serves that
  author's key set (`GET keys`), and the s2s/2 identity document the host already serves names an hsig key that is in
  force in that set (`locatorBinds`). No daemon change is needed.
- **For a shelter:** the author's `Person/self` record lists it as a `ContactPoint` with `contactType: "shelter"` and
  its door address as `url`, first preferred (`sheltersOf` in [src/records.ts](src/records.ts)), and the shelter's
  catalog marks the author with `shelter: true`.

## The envelope

The envelope is the one wrapper the network carries ([src/envelope.ts](src/envelope.ts)), and a thin one, as in Atlas.
It says who signed one schema.org record and when. It says nothing about what the record means: it names no operation
and no record key. Whether a record replaces an earlier one, takes one down, likes or follows something is read from
the record itself ([Versions and deletion](#versions-and-deletion)). One of the author's device keys signs each
envelope on its own, so anyone holding it and the author's key set can verify it: no checkpoint, no proof, no trust in
whoever served it.

```
{ head, sig, record | sealed }
```

`head` is exactly what the device signs, for the purpose `envelope`:

| Field | Meaning |
| --- | --- |
| `v` | `4` |
| `author` | the author id |
| `signer` | the device key's id |
| `n` | the signer's count on this lane, from 1 |
| `lane` | `"sealed"` for the sealed lane; absent for the public one |
| `at` | the device's clock when it signed; it orders versions of a record and nothing else |
| `body` | SHA-256 hex of the canonical JSON of the record, or sealed record, it carries |

- An envelope on the public lane carries `record`. One on the sealed lane carries `sealed` and has `lane: "sealed"`.
- **Id:** SHA-256 hex over the canonical `{ head, sig }`. The record is covered through `body`, so a large record
  never makes the signed payload large.
- **Limits:** the head is at most 4 KB of canonical JSON and the whole envelope 512 KB. A record is at most 64 KB; a
  sealed body at most 96 KB of base64.
- **The count stays in the head**, though it says nothing about the record: a removed key's work is cut off by it,
  and how complete a holder is is measured in it ([Counters, lanes and gaps](#counters-lanes-and-gaps),
  [Heads and coverage](#heads-and-coverage)).

**A husk** is an envelope without what it carried: `{ head, sig }` alone. A holder that dropped an envelope's content
may keep and serve its husk ([Versions and deletion](#versions-and-deletion)). The signature is over the head, so a
husk verifies on its own and has the envelope's id. It shows that the author's device signed at that count, and
nothing of what it signed.

**Verifying an envelope** (`checkEnvelope(envelope, keySet, verify)`), in order:

1. Within the size limits.
2. `head.author` is the author whose key set was given.
3. `keyStatus` of the signer at its lane and count is `ok`.
4. `sig` verifies under the signer's hsig/1 key, for `envelope`, over `head`.
5. What it carries hashes to `body`.
6. A record fits its type's profile and derives the key its type's rule asks for, and a `DeleteAction` names content
   of the author who signed it (`checkRecord`, [Records](#records)). A sealed record shows a holder nothing more to
   check; its recipients check what they open.
7. No reference in the record names an author by host (the strict log's `inp://<host>` forms).

`checkServed` takes what a holder served, checks it as whichever it is, an envelope or a husk, and says which. A husk
has only its head to show, so it gets steps 1 to 4.

**Writing.** The device takes its next count on the lane, its clock and the digest of what it carries, and signs the
head (`buildEnvelope`). In a sandbox that is `api.identity.sign("envelope", head)`.

**Approval.** A host that has a person approve an envelope before its device signs it (a sandbox's approvals queue) shows
them `approvalDigest(head)`: SHA-256 hex over the canonical `{ protocol, kind: "envelope", author, body, lane? }`,
leaving out what the device only takes at signing (its key, count and clock). The record is approved through its
digest, so nothing about what it means can change between the yes and the signature. The head may carry the host's
proof of that yes as `cosign` (in a sandbox, a passkey's assertion over the digest). It is an unknown field to this
version, so it is inside what the device signs. A reader that knows its form checks it over `approvalDigest(head)`; one
that does not still verifies the envelope.

## Counters, lanes and gaps

**Each device key keeps its own counter**, 1, 2, 3…, per lane. Devices never coordinate. An author's history is the
union of its keys' counts.

**Gaps are allowed and visible.** A count no holder has shown is a gap: a registry dropped it, or a device burnt a count
on a draft it never sent. A gap is never a reason to refuse an envelope or distrust a holder. It is a reason to ask
another holder ([Heads and coverage](#heads-and-coverage)). A count a holder answers with a husk is no gap: the
envelope is accounted for, and only its content is gone.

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

## Versions and deletion

What an author says now is worked out from its records, the same way by every reader, so two readers holding the same
envelopes agree ([src/envelope-state.ts](src/envelope-state.ts), `stateOf`).

**Versions.** A record's key is derived from the record ([Records](#records)). Every envelope of one author whose
record derives the same key is a version at that key, whichever device signed it. The current one has the later `at`;
at the same `at`, the greater envelope id. So an edit is the same record signed again with the same `identifier`, and
a changed vote is a second vote on the same question.

- A device whose clock runs ahead wins until it is corrected. A holder should refuse an envelope signed well ahead of
  its own clock (its policy; nothing a reader can check).
- A record that derives no key is a one-off. It has no versions, and it stands until it is deleted.

**Deletion is a record too.** A `DeleteAction` names, in `object`, content of the author who signs it:

| `object` | What it does |
| --- | --- |
| `inp://<author>/<Type>/<rkey>`, a record by key | It is a version at that key: the one that says there is no record. While it is the latest, the key holds nothing. A record signed later at the same key brings it back. |
| `inp://<author>/<envelope id>`, one envelope | That envelope is no version at all. An earlier version at its key, where a reader still has one, is current again. |

- Undoing a like or a follow is a `DeleteAction` on its key.
- To take a record down for good, delete it by key: that covers every earlier version. Deleting one envelope takes out
  that version alone.
- An author deletes only its own content. `checkEnvelope` refuses a `DeleteAction` that names another author's, and a
  reader that meets one anyway reads no deletion from it.
- A deletion is not undone by deleting it. A `DeleteAction` that names another `DeleteAction`'s envelope does nothing,
  because holders need a deletion to go on honouring it. The author signs the record again instead.
- A reader can apply only a record it can read, so a sealed `DeleteAction` is applied by its recipients and by nobody
  else ([Sealed records](#sealed-records)).

**What a holder drops.** `stateOf` also says what a holder of these envelopes drops:

- It MUST drop the content of every envelope a `DeleteAction` it holds covers (`deleted`): the envelope one names, and
  every version a by-key one supersedes at its key.
- It SHOULD drop the content of every other version a later one replaced (`superseded`).
- It may drop anything else by its own policy.

In place of what it dropped it may keep and serve the husk (`huskOf`), so the count stays accounted for and the
envelope's id still answers. A holder that honours deletions keeps a `DeleteAction` whole while it is the latest
version at its key, or names an envelope: it is what tells the holder to drop a copy that arrives late. `stateOf`
never lists one of those to drop.

A deletion reaches the holders that receive it and honour it. Nothing here can make a holder forget what it was
already served.

**Consensus-tier records are never sealed or taken back.** A record whose `additionalType` is `intentic-ledger/1`
belongs to the parked ledger: `sealRecord` refuses to seal one, `openSealed` refuses one found sealed, and no holder
drops one. A `DeleteAction` naming it, or a later version at its key, hides it from the social tier (`stateOf` lists
it neither as standing nor as something to drop) and undoes nothing on the ledger. Its profiles allow no free text, so
nothing personal lands where it cannot be deleted.

## Records

- **Shape** ([src/records.ts](src/records.ts)): `{ "@context": "https://schema.org", "@type": … }`, at most 64 KB of
  canonical JSON.
- **Profiles** for the types the protocol gives meaning to. Each states its fields and how its records are keyed:

  | Type | Key | Required | References |
  | --- | --- | --- | --- |
  | `SocialMediaPosting` | its `identifier` | `identifier`, `text` | `sharedContent` (a quote), `mentions` |
  | `Article`, `BlogPosting` | its `identifier` | `identifier`, `headline` | `mentions` |
  | `Comment` | its `identifier` | `identifier`, `text`, `parentItem` | `parentItem`, `isPartOf` (the thread's first record): content |
  | `LikeAction`, `DislikeAction`, `ShareAction`, `BookmarkAction`, `AgreeAction`, `DisagreeAction`, `VoteAction` | derived from `object` | `object` | `object`: content |
  | `EndorseAction` | derived from `object` | `object` | `object`: an author or content |
  | `FollowAction` | derived from `object` | `object` | `object`: an author |
  | `DeleteAction` | the key it deletes, or none | `object` | `object`: a record by key or an envelope, of its own author |
  | `Person` | `self` | `name` | none; `contactPoint` lists its shelters |
  | `DataCatalog` | `self` | `dataset` (the types the author publishes) | none |

  "Content" is an envelope, a record by key, or another network's record or page.
- **Open world.** Any other type is a record too (`Legislation`, `Recipe`, a type of your own): carried, hashed,
  verified and indexed by its relations like the rest. It is keyed by its `identifier` when it carries one that is an
  rkey (below), and is a one-off otherwise.
- **Profiles only grow.** They gain optional fields only, and keep fields they do not know.
- **Keys are derived, never carried** ([src/record-key.ts](src/record-key.ts), `keyOf`). A key is `<Type>/<rkey>`,
  computed from the record's own data by the rule its type's profile states. A writer, a holder's index and a reader
  all compute the same one, and nobody can file a record under a key its data does not give:
  - `self` for what an author has one of;
  - for an action taken once per target, the first 128 bits of SHA-256 over the target's URI, so liking a post twice
    is one key and a changed vote is a newer version of the first;
  - the record's schema.org `identifier` for everything else: 1 to 128 characters of `A-Z a-z 0-9 . _ ~ : -`. A writer
    sets a 13-character time id (`timeRkey`) on a new post, comment or article, and signs the same identifier again
    to edit it;
  - a `DeleteAction` that names a record by key is filed at that record's key, where it is the version that says
    there is no record. One that names an envelope has no key.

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

An envelope reference pins one version, as ATProto's `uri + cid` does, and still names it where a holder kept only its
husk. A record reference follows the current version, which suits a profile; its key is the one the record's data
derives. A `DeleteAction` names what it takes down with these two forms. An index keys what points at a thing by the
URI as `formatReference` spells it.

**Relations are open.** Any property holding a reference is a relation named `<Type>.<property>`
([src/record-edges.ts](src/record-edges.ts)): `Comment.parentItem` is a reply, `LikeAction.object` a like,
`Legislation.legislationChanges` an amendment. The protocol keeps no list, so a type it has never heard of files its
relations too. A reference in a nested object is filed under the nearest property. Every index derives the same edges,
over the records that stand: a `DeleteAction` is never one, so it is not listed among what points at a thing.

**The strict log's forms** (`inp://<host>`, `inp://<host>/<seq>/<leaf>`, `inp://<host>/<Type>/<rkey>`, intentic-network/2)
are read by [src/log-refs.ts](src/log-refs.ts), so that an envelope's record using one is refused. Where a
URI could be read either way, an `ia…` author id wins.

## Sealed records

A sealed record is readable only by its recipients, carried in an envelope any holder relays and stores without being
able to open it ([src/sealed.ts](src/sealed.ts)).

- **KEM-DEM:** a fresh content key encrypts the record under AES-256-GCM. For each recipient the host's hkem/1 makes a
  one-time key that wraps the content key. Up to 64 recipient slots. A larger group gets a group key sealed to its
  members once, and records are sealed to the group.
- **Recipients are device keys.** An author is reached through every key in force in its key set that names an `hkem`
  (`recipientsOf`), so sealing to Bob means one slot per Bob device.
- **Bound to its author:** the body and every slot are bound to `{ protocol: "intentic-network/4", author, lane:
  "sealed" }`, so a sealed record copied into another author's envelope does not open.
- **Hiding the recipient:** a slot may carry `to`, the first 128 bits of SHA-256(`"intentic-network/4 recipient\0"` ‖
  the recipient's hkem public key), so the recipient finds its slot at once. Anyone holding that key can compute it, so
  a sender who must hide the recipient leaves it out and the recipient tries the slots.
- **Hiding what it is:** the envelope names no type and no key, so a holder learns neither. A recipient opens the
  record (`openSealed`, which holds it to its profile and key rule with `checkRecord`, as a public record is held) and
  derives its key from its data (`keyOf`). So a sealed vote is still one vote per question, and a sealed edit replaces
  what it edits.
- **Deleting one:** a sealed `DeleteAction`, which only its recipients read and apply. A holder cannot tell it from any
  other sealed record, so it keeps the ciphertext the deletion covers. A public `DeleteAction` naming the sealed
  envelope by id makes honest holders drop it too, and shows everyone that this one envelope was deleted.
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
  (husks included), public lane only. `held` ends at or before `max`. An author's heads are `{ author, keys }`, at most
  64 keys. `gapsOf(held, max)` is what is missing.
- **A husk counts as held.** A holder that drops what a `DeleteAction` covers must not rank below one that ignores the
  deletion, so a count answered with a husk is a count held. That leaves nothing to gain by husking a record that
  still stands: the husk keeps the hsig/1 signature, about 4.7 KB, which is most of what an ordinary envelope weighs.
  Counts cannot tell a holder that husked a standing record from one that kept it. Comparing holders does: another one
  serves the record whole, and nothing the first can show says it was deleted or replaced.
- **Merging** heads from several holders takes, per key, the highest `max` any of them knows and every count any of them
  holds (`mergeHeads`).
- **Trust a max only once shown.** A holder could claim a huge `max` to make everyone else look incomplete. A reader
  counts a `max` only after some holder has served it the envelope at that count, verified.
- **Clipping to the key set** drops keys the set never added and cuts a removed key to its `upTo` (`clipHeads`).
- **Coverage** of a holder, for the authors asked about: per key, the counts it holds from 1 to the highest count known,
  against the sum of those highest counts (`coverageOf`). The ratio is 1 when nothing is known.
- **Ranking:** by coverage ratio, then by envelopes held, then by name, so the order is stable (`rankHolders`).
- **Weight.** Coverage and ranking count every envelope as one, unless the reader hands in a weight:
  `weight(author, signer, from, to)`, what the envelopes of one key at counts `from` to `to` count for together, a
  number at or above zero (below zero counts as zero), the envelopes named the way counts name them. That is where a
  value the network puts on an envelope later (FairShares burnt on it, once the ledger is live) enters ranking without
  another shape. Coverage asks it once for each range a holder holds of a key and once for the counts from 1 to the
  key's highest known count, never once per count, so a max near 2^53 costs nothing: a weight a key's envelopes share
  is one multiplication, and one that sets a few envelopes apart adds up those it knows of in the range. It goes with
  maxima a holder has shown. Without a weight nothing changes.
- **Spot checks.** A reader asks a holder for a few counts drawn at random from what it claims to hold of a key
  (`spotCheck`), fetches them with `GET envelopes`, and verifies them. A count it cannot answer with an envelope or a
  husk that verifies (`missedCounts`) is a claim it could not back. A catalog claim is signed, so a holder caught this
  way has signed the lie.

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
the key set before it keeps it, drops what the author's `DeleteAction`s cover, and serves husks for what it dropped.

**Bridges.** A bridge reads another network; it never becomes an author of what it read. Foreign content keeps its own
proof (an ATProto record under its repository's signed commit, a Nostr event under its own signature) and is never
re-signed into an envelope. A record here that is about it references it by its own URI: `at://` with its `cid`, or
`nostr:<event id>`, which is the hash of the signed event.

## Doors

What a holder serves, relative to where it mounts them ([src/doors/node-wire.ts](src/doors/node-wire.ts)). A sandbox mounts them at
`/door/intentic.network/v4/`. Every query and body has a zod schema there with its limits. Query values are strings;
numbers are coerced, and a list is comma-separated with each item once.

### Read doors

Every holder serves these over what it holds. Each answer verifies on its own against the author's key set.

| Door | Query | Answer |
| --- | --- | --- |
| `GET keys` | `author`, `cursor?` | `{ author, statements, cursor? }`: 64 statements of the author's key set as this holder has it, a page at a time; a `cursor` means there is more |
| `GET envelopes` | `author`, `key` (a device key id), `from`, `to` (inclusive, fewer than 256 apart), `lane` (`public` by default) | `{ envelopes }`: what it holds in that range, each whole or as its husk; a count it lacks is absent, and two at one count are both served |
| `GET envelopes/ids` | `ids` (up to 64 envelope ids) | `{ envelopes }`, as above: whatever their author; a husk answers for its envelope's id |
| `GET heads` | `authors` (up to 64) | `{ heads }`: per author and key, `max` and `held` |
| `GET stream` | `authors` (optional, up to 64) | server-sent events: `envelope` (data: an envelope or a husk) and `keys` (data: `{ author, statement }`) |
| `GET record` | `author`, `key` (a record key) | `{ envelope }`: the latest version at that key, as records derive it: a record's envelope, or that of the `DeleteAction` that took it down; 404 when it holds none |
| `GET blob` | `sha256` (hex) | the bytes |
| `GET index/refs` | `target` (a reference URI), `rel?` (`<Type>.<property>`), `cursor?`, `limit` (default 50, at most 100) | `{ items, cursor? }`: the envelopes of the records that stand and reference the target |
| `GET index/counts` | `target` | `{ target, counts }`: per relation, how many records that stand point at it; a claim, checkable by paging `index/refs` |
| `GET index/search` | `q`, `type?`, `lang?`, `author?`, `cursor?`, `limit` | `{ items, cursor? }`: envelopes; how words match is the holder's own |
| `GET catalog` | `cursor?`, `author?` (the page listing one author) | `{ page }`: a signed catalog page |
| `GET labels` | `subject` (a reference) | `{ labels }`: the labels it published about it, at most 100 |
| `GET guide/search` | `author?`, `type?`, `lang?`, `q?` (at least one of `author`, `type`, `q`), `cursor?`, `limit` (at most 50) | `{ pages, cursor? }`: registries' own signed catalog pages, best coverage first |

A husk is served only where envelopes are paged by count or by id, and on the stream. `record`, the index doors and
every write door carry whole envelopes.

### Write doors

Each takes a JSON body, refused unread past its byte limit. A host may set lower limits, never higher ones.

| Door | Who | Body | Answer |
| --- | --- | --- | --- |
| `POST push` (8 MB) | an author's device, to its shelter | `{ request, envelopes, statements? }`: a signed request, up to 64 of the author's own envelopes, up to 32 statements of its key set (new ones, and the signing key's way in for a shelter that may hold none); at least one item | `{ accepted, refused }`: ids taken, and `{ id, reason, label? }` for the rest |
| `POST deliver` (1 MB) | anyone, into an author's inbox at its shelter | `{ to, envelope, statements?, pow }`: the recipient's author id, an envelope that references it or is sealed, up to 32 statements of the sender's key set (its inception and its signing key's way in), the work | `{ id }` |
| `POST inbox` (64 KB) | the author, pulling from its shelter | `{ request, cursor?, limit?, ack? }`: a signed request, page size (default 50, at most 100), up to 256 delivery ids it has, which the shelter may then drop | `{ items, cursor? }`: oldest first, each `{ id, received, envelope, statements? }` |
| `POST guide/announce` (16 KB) | anyone, to a guide | `{ url, pow }`: the https address where a holder's doors are mounted, ending in `/` | `{ ok: true }` |

- **Push:** the shelter checks the request (method `POST`, path `push`, itself as holder), merges the statements into
  its copy of the author's key set, then checks each envelope, which must be the requester's own.
- **Deliver:** the shelter accepts only for authors it shelters. It verifies the envelope against the sender's key set,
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
request: { v: 4, method, path, holder, author, signer, at, nonce, body }
```

- `path` is the door relative to the mount (`push`, `inbox`), and `holder` is the holder's author id, so a request
  cannot be replayed at another door or another holder.
- `at` must be within five minutes of the holder's clock, and the holder remembers each `nonce` (128 random bits, hex)
  for that long, so it cannot be replayed at the same one.
- `body` is SHA-256 hex over the canonical JSON of the request body as sent, without `request`, so nothing in it can be
  swapped. Defaults are not filled in first.
- The holder checks all of that, that the signer is in force now in the author's key set, and the signature
  (`checkRequest`).

**Proof of work** guards the doors anyone may use (`deliver`, `guide/announce`). The work is a `nonce` (1 to 32 hex
characters) for which SHA-256 over the canonical `{ pow: "intentic-network/4", subject, nonce }` starts with at least
`bits` zero bits. The subject names what it pays for, so it pays for nothing else:

- `deliver`: `{ door: "deliver", holder, to, id }`, with the shelter's author id, the recipient and the envelope id;
- `guide/announce`: `{ door: "announce", holder, url }`, with the guide's author id.

A holder names the bits each door wants, 0 to 32, in its catalog (`pow.deliver`, `pow.announce`).

## Catalogs

A holder is an author too, with a key set of its own. Its catalog says what it holds, paged, each page signed on its
own for the purpose `catalog`, so a guide can hand a single page to a reader ([src/doors/catalog.ts](src/doors/catalog.ts)).

| Page field | Meaning |
| --- | --- |
| `v`, `holder`, `signer`, `at` | `4`, its author id, the key that signed, when |
| `url` | the https address its doors are mounted at, ending in `/` |
| `roles` | some of `shelter`, `registry`, `guide` |
| `types?`, `languages?` | what it keeps; absent for any |
| `pow?` | `{ deliver?, announce? }`: the bits its open doors want |
| `authors` | up to 128 entries: `{ author, keys, types?, languages?, shelter? }`, `keys` being that author's heads here |
| `peers?` | up to 32 https addresses where other holders' doors are mounted (each ending in `/`, each once): the registries it reads from, or a guide's best |
| `page?`, `next?` | this page's cursor (absent on the first) and the next one's (absent on the last) |

A reader checks a page against the holder's key set (`checkCatalogPage`), reads its heads (`catalogHeads`), ranks
holders by coverage, and spot-checks the one it picks. No Merkle tree: a page is a signed claim, and a false one is
caught by asking for the counts it claims.

**Gossip.** `peers` is how a guide that knows one holder finds more, so no single guide or list is where discovery
starts: a guide reads the catalogs of the holders it was told of (its own seed list, an announcement, another page's
`peers`) and follows their `peers` in turn. A peer named there is a lead and nothing more: the guide fetches that
holder's catalog from the holder itself and checks it against the holder's own key set.

## Moderation

A holder may refuse anything (to keep it, serve it, index it, deliver it), at any time, and owes no reason. When it
wants to give one others can quote, it signs a label, for the purpose `label`:

```
{ v: 4, holder, signer, at, subject, value, note? }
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

## The strict log (what is kept of it)

intentic-network/2 kept one append-only, host-addressed log per author, under signed checkpoints, with inclusion and
consistency proofs. The social tier no longer uses it. Its parts still here are the ones the network extension reads:
[src/merkle.ts](src/merkle.ts) (the RFC 6962 tree, which its own signed log is built on), and `log-entry.ts`,
`log-checkpoint.ts` and `log-verify.ts`, which check again a record it stored from an intentic-network/2 host (the
bundle of entry, proof and checkpoint). Serving, syncing and replaying such a log (`log-wire.ts`, `log-state.ts`, the
range and append checks) left the tree on 2026-12-22, the day after the parked ledger that built on them
(`_shared/network-ledger`); both are whole in git.

## Parked

Kept for later, and not part of this version:

- **The ledger** (intentic-ledger/1): FairShares, personhood and law on one agreed consensus tier, specified in
  `_shared/network-ledger`, taken out of the tree on 2026-12-21 while it is parked (it is whole in git). Only its marker rule (never sealed, never taken back by a deletion) is live
  here.
- **Witnessing:** co-signed checkpoints, which caught a host showing two readers two histories.
- **FairShares**, and with them paid shelter capacity (Atlas's `RentAction`) and Atlas's ranking of registries by burn.
  Coverage already takes a weight per envelope, which is where burn would enter.
- **Identity verification:** personhood attestations, and the trust levels (domain, passkey, issuer) beyond the key set.

## What changed from intentic-network/3, and why

The owner chose Atlas's model for the envelope: a thin signed wrapper around one strictly validated schema.org record,
with everything a record means read from the record.

| intentic-network/3 | intentic-network/4 | Why |
| --- | --- | --- |
| The head names an operation (`op`: `put` or `del`) and a record key | the head says who signed and when: `{ v, author, signer, n, lane?, at, body }` | the wrapper carries data and decides nothing; one place, the record, says what it means |
| A record key carried in the head and checked against the record | a key derived from the record (`keyOf`), by the rule its type's profile states | one derivation for the writer, the index and the reader, and no way to file a record where its data does not put it |
| Posts, comments and articles keyed by a time id in the head | they carry it as their schema.org `identifier` | the key has to come from the data |
| `del`, an operation that carries nothing | a `DeleteAction` record naming a record by key or one envelope | deleting is data like the rest, so a like and its undo are read the same way |
| `erases` in the head, asking holders to delete the envelopes it lists | a `DeleteAction` covers what it supersedes or names, and holders must drop that | one act, where a `del` and its erasures were two that could disagree |
| A stub `{ erased, by }`, which stands only beside its eraser | a husk `{ head, sig }`, which verifies alone | a count is accounted for without a second envelope, and a holder may husk what was only replaced |
| A sealed record bound to `{ protocol, author, key }`, its type public unless filed under `Sealed/<rkey>` | bound to `{ protocol, author, lane }`; its type and key always hidden | the head has no key left to bind or to show |
| The approval digest covers `op`, `key`, `body`, `lane` and `erases` | it covers `author`, `body` and `lane` | the record is all there is to approve |
| Coverage counts envelopes | it can weigh each one (`weight`) | room for FairShares burn in ranking, without another shape |
| Doors at `/door/intentic.network/v3/` | at `/door/intentic.network/v4/` | a new version; nothing of version 3 is read |

What stayed: the count each device key keeps per lane, the latest-wins rule per key, references, sealing itself,
catalogs, signed requests and proof of work, the last three with a new version number.

## What changed from intentic-network/2 to intentic-network/3, and why

| intentic-network/2 | intentic-network/3 | Why |
| --- | --- | --- |
| An author is a host's log (`inp://<host>`) | an author is its genesis key (`inp://<author id>`) with a key log | a host is only a locator; moving or adding a device must not change who you are |
| One RFC 6962 log per author, signed checkpoints, inclusion proofs | each envelope signed on its own, verified with the key log | any envelope verifies alone, so a holder may keep a part of an author and drop the rest |
| One sequence per author | a counter per device key and lane | devices never coordinate; gaps show instead of breaking verification |
| An entry referenced by position and leaf | an envelope by its id; a record by key | the id is the hash of what was signed, valid wherever it is held |
| Erased positions kept in the tree | stubs explained by their eraser (husks, since version 4) | no tree to keep whole |
| Index answers as bundles (entry, proof, checkpoint) | index answers as envelopes | an envelope needs no proof beside it |
| `notify`, a hint to the author's node | `deliver` into the author's inbox at its shelter, behind proof of work | the author may be offline; its shelter is not |
| Consistency proofs and witnesses caught a forked history | duplicate counts flag a cloned key | there is no single history to fork; this version cannot prove an author showed everyone the same set |
| Doors at `/door/intentic.network/v2/` | at `/door/intentic.network/v3/` | a new protocol |

The cost: an hsig/1 signature is 4.7 KB on every envelope, a like included. The owner chose independence of each
envelope over that weight.

## Where it differs from Atlas, and why

The roles, schema.org, post-quantum signatures, sealed envelopes and guide-driven discovery come from Atlas
(`refs/atlas`, DATA-EXCHANGE.md §2). Since version 4 so does the envelope's model: a thin signed wrapper, with what a
record replaces, deletes, likes or follows read from the record. It differs where Atlas's own assessment found weak
points:

| Atlas | Here | Why |
| --- | --- | --- |
| A guide's answers are unsigned and rank registries by burn | a guide answers with registries' own signed catalog pages, ranked by coverage, each checked against the registry's key set and spot-checked | Atlas found guide trust "high": a guide could steer every pull; here it can only leave things out |
| A bridge becomes the author of what it imports | foreign content keeps its own proof and is never re-signed | a re-signed copy proves only the bridge; two bridges made duplicates |
| Order by server ingest time; a peer could replay old envelopes and hold back new ones unseen | a count per device key in every head | a held-back envelope shows as a gap any other holder fills, coverage is measured in counts, and a stolen key is cut off by count rather than by a clock |
| One key per identity, with delegated permits | a key set: add, remove by count, s2s rotation, offline recovery | devices come and go; a stolen key is cut off without a clock |
| Most types keep every version side by side | one fixed rule for every type: the latest version at a derived key, by signed time and id | two readers of the same envelopes must agree on what is current; Atlas left the choice to each UI |
| Links outside the signed envelope (`linksTo`) | references inside the signed record | a registry could add or remove a reply |
| Requests signed as `method\|ts\|path`; work on every request | a signed request naming the holder, a nonce and the body's digest; work only on open doors | the body and the holder were not covered; authenticated authors need no work |

## Open questions

- **Type-scoped coverage.** Heads count all of an author's public envelopes, so a registry that keeps only some types
  looks incomplete. A catalog entry says which types it keeps, but no count by type exists.
- **An author with no recovery key.** Only an inception names the first recovery key. An author whose inception names
  none, not even by fingerprint, never has one: a key that could add a recovery key would hold the recovery key's power
  over every other key. That leaves a sandbox that made its first recovery key after its node wrote the inception
  without recovery here. It can start again under a new inception that names the key, which is another author.
- **A stolen inception key.** Nothing stands above the root but the recovery key, so only the recovery key removes it.
  An author with no recovery key whose root is stolen is lost.
- **A stolen recovery key** is not survived: it removes every key and brings in its own. One that had already named
  its successor adds and vouches for nothing more, but it can still sign a second statement at a count it used. That
  voids a statement of its own, and at the count that named the successor it ends the author's recovery line, with
  everything later recovery keys signed. Destroy a recovery key once it has named its successor.
- **A replaced recovery key.** When the owner makes a new recovery key, the daemon keeps no secret of the old one to
  sign a `recovery` statement, so the set goes on naming the old key, and a recovery by the new one is not followed. A
  lost recovery key means no recovery.
- **A rotation the node missed.** The daemon's identity document carries only the latest vouch. A node that wrote no
  handover for one rotation before the next has lost that link, and the newest key then needs a key above it, or the
  recovery key, to add it. The daemon keeping every vouch since the node last wrote would close this.
- **A long line of rotations.** Every handover lengthens the path its successor is verified by, and a key more than 32
  statements from the inception does not count. The 32nd key of a line has to come in by an `add`, or by the recovery
  key's vouch, instead.
- **A key that left can still sign its handover again.** A handover carries no count, so the counts a key left with do
  not stop it. Signed again it can only take away: lower counts for the key it replaced, or, when the recovery key
  vouched for it, removals of its sandbox's still earlier keys. That voids envelopes those keys signed long ago. A key
  above it, or the recovery key, ends it by removing the key with `keeps`, or by annulling the statement.
- **What every holder saw.** Two statements at one count void each other only for a reader that holds both. Nothing
  here proves that an author showed every holder the same set.
- **s2s/1 recovery keys** (`isr1:`) are not read. A sandbox whose recovery key is still s2s/1 has no recovery here until
  it rotates it.
- **A long-lived author** fills the 1024 statements a holder keeps for it. Compacting a key set is open.
- **Clock skew.** A device with a clock ahead wins supersession; how far ahead a holder tolerates is policy.
- **The sealed count** shows one key's sealed volume to anyone holding two of its sealed envelopes.
- **Serving bridged content** in its native form, with its proof: no door yet.
- **`api.identity.open`**, so a sandbox can open sealed records without its key leaving the daemon.
- **Withholding.** A holder can hold back an author's latest counts, and a reader learns of them only from another
  holder.
- **A husk's key.** A husk does not say which key its record had. A reader that holds an old version whole, and only
  husks of what replaced it, takes the old one for current until some holder serves it the later version or the
  `DeleteAction`.
- **Legal:** who is the controller of copies registries keep, and what a deletion owes them.

## Key files

- [src/keys/key-set.ts](src/keys/key-set.ts): reading a key set, its authority tree, removals by count and s2s rotation.
- [src/envelope.ts](src/envelope.ts): the envelope, its id, verification, husks.
- [src/records.ts](src/records.ts): the record shape, the profiles, and the key each record derives.
- [src/envelope-state.ts](src/envelope-state.ts): what an author says now, and what a holder drops.
- [src/heads.ts](src/heads.ts): ranges, heads, coverage, spot checks, duplicate counts.
- [src/doors/node-wire.ts](src/doors/node-wire.ts): every door and its shapes.

## Commands

```sh
pnpm --filter @intentic/network-protocol test
pnpm --filter @intentic/network-protocol typecheck
```
