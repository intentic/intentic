# network-ledger

intentic-ledger/1: the network's consensus tier, where FairShares, personhood and law are entries in per-account chains that witness quorums certify and that close into one agreed state once a day.

This README is the normative specification. The package holds what every implementation must share: the zod schemas
of every record profile and wire shape, the integer arithmetic, the hashing of ids, certificates and the state tree,
golden vectors, and a Quint model of the safety argument. It also holds the rules themselves as pure functions (the
ledger core): the state transitions of every record, an honest witness's decisions, batches and certificates, the close
(commit, reveal, listing, computation, agreement), evidence, scoring and reconfiguration, and light-client proofs, with a
deterministic simulation that runs them under faults ([Simulation](#simulation)). It holds no key and does no I/O, like
[network-protocol](../network-protocol), whose logs it builds on: a host hands in an hsig/1 verifier, a checkpoint
verifier and its witness's signing door, and persists what the functions return.

"Must" is a rule; a node that breaks one is faulty. Numbers in `code` are parameters ([Parameters](#parameters)).

## Properties

Each is a statement a test, the model or a reader can check. "f" is the faulty weight of an epoch's witness set.

| | Property | Checked by |
| --- | --- | --- |
| P1 | **Safety.** (a) While f is below a third of an epoch's weight, no two conflicting entries of one account are both certified, in one epoch or across the lodging window, and no entry certified and lodged in time is contradicted by the agreed state (a log account's registration excepted, [Checkpoint keys](#checkpoint-keys)). (b) Every quorum of precommits for an epoch's close names the same close value. (c) Whatever f, no entry of a log account is applied or held unless the checkpoint key the state pins for the account signed the checkpoint it was shown in. | Quint: `certify` (`noConflictingCertificates`, `noConflictingCertificatesInWindow`, `noCertificateContradicted`, `nothingLost`, `noForgedApplied`), `close` (`oneClose`, `agreement`); [safety.test.ts](src/safety.test.ts) (forged entries, rotations, unregistered accounts); the simulation, 4,400 seeds |
| P2 | **Determinism.** The same previous state and the same close value give a byte-identical state root on every node. | Validity is recomputation ([Agreeing](#agreeing-on-the-close)); a reveal's digest fixes everything the computation reads ([The close value](#the-close-value), step 1); the vectors fix every hash ([vectors](vectors)); the simulation compares every honest witness's computed state with the close it decided, one witness computing everything on its own; [safety.test.ts](src/safety.test.ts) serves one reveal three ways (without a body, its certificates reordered, a damaged copy first) |
| P3 | **Conservation.** At every close, the sum of all balances and held reserves equals issued − decayed − destroyed; no balance or reserve is negative; every debit is covered by the balance at its place in its chain. | Quint: `certify` (`conservation`, `noAlarm`); `closeBalance` tests; the property test over random histories ([conservation.test.ts](src/conservation.test.ts)); the simulation |
| P4 | **One history per account.** The entries the agreed states apply to an account form one chain. | Quint: `certify` (`oneHistory`); the simulation |
| P5 | **Everything provable.** Every balance, held reserve, burn score, rank, tally, personhood tag, witness weight and the supply is a leaf of a state tree whose root precommits worth a quorum sign. | `verifyState`, `checkCloseCertificate`, vectors |
| P6 | **Hybrid signatures throughout.** Every signature the ledger accepts is hsig/1 (Ed25519 and ML-DSA-87, both verified); a key or signature of any other length is refused by the schema before anyone verifies it. | Schemas (`HsigSigSchema`, `HsigPublicKeySchema`) and vectors that refuse Ed25519-only and ML-DSA-only signatures |
| P7 | **No privileged party after handover.** Once a handover law takes effect, `founders` is empty and every change of rules passes a public vote; no key, operator or verifier can change a rule, a balance or the witness set alone. | State rule ([Governance](#governance)); the `rules` leaf is provable; the simulation's governed runs, 1,000 seeds |
| P8 | **Graceful halt.** If a third or more of the weight is unavailable, certification and closes stop, nothing forks, the social tier carries on, and the ledger resumes from the last close when enough witnesses return. | Safety needs no timing (P1 holds in every interleaving the model explores); [Halting](#halting-and-resuming); the simulation's outage runs, 400 seeds |

## The shape of it

```dag
{ "title": "An entry's way to the agreed state", "direction": "LR",
  "nodes": [
    { "id": "owner", "label": "Account owner", "note": "log or personhood key", "accent": "1" },
    { "id": "witness", "label": "Witnesses", "note": "7 to 21, weighted", "accent": "2" },
    { "id": "cert", "label": "Certificate", "note": "votes worth > 2/3", "accent": "2" },
    { "id": "close", "label": "Daily close", "note": "commit, reveal, Tendermint", "accent": "3" },
    { "id": "state", "label": "Agreed state", "note": "sparse Merkle root", "accent": "3" },
    { "id": "light", "label": "Light client", "note": "proof + close certificate", "accent": "4" }
  ],
  "edges": [
    { "from": "owner", "to": "witness" }, { "from": "witness", "to": "cert" }, { "from": "cert", "to": "close" },
    { "from": "close", "to": "state" }, { "from": "state", "to": "light" }, { "from": "cert", "to": "light", "dashed": true }
  ] }
```

What to notice: there is no global order of entries. Each account is its own chain (a block-lattice), and an entry is
final once certified, seconds after it is signed. The only global agreement is the close, once an epoch, on one value:
the state root that every balance, tally and weight is proven against. This is FastPay, Zef and Linera's design, for the
reason Guerraoui et al. (2019, "The consensus number of a cryptocurrency") give: spending from one account needs only
that account's owner to be consistent, not a total order of everyone.

## Words

- **Account**: what holds shares and writes entries. A **log account** is an author, `inp://<address>`, whose entries
  are records in its own intentic-network/2 log (a registry, a witness, a verifier), shown under checkpoints signed by
  the **checkpoint key** the state pins for it ([Checkpoint keys](#checkpoint-keys)). A **personhood account** is
  `ph:<hex>`, the SHA-256 of a raw hsig/1 public key held by a person's own client, whose entries form a **key chain**.
- **Entry**: one consensus-tier record in an account's chain, at a **height** (1 for the first). Its **id** is 32
  bytes, hex: a log entry's RFC 6962 leaf hash, or SHA-256 of a key-chain entry's canonical JSON without `sig`.
- **Epoch**: the time between two closes, a day by default. Epoch 0 starts at genesis.
- **Witness**: a log account in an epoch's **witness set**, with a **weight**; the weights of a set total 10,000. A
  **quorum** is more than two thirds of the total: `floor(2W/3) + 1`, 6,667 of 10,000.
- **Vote**: a witness's statement that an entry is the next in its account's chain. Votes are signed in **batches**.
- **Certificate**: one vote and batch signatures on it from witnesses worth a quorum. An entry with one is **certified**.
- **Lodging**: handing a certificate to witnesses, so they build on it and reveal it at the close.
- **Pending / held**: an entry the close saw a vote for but no certificate, and the balance reserved to pay it.
- **Close**: the end of an epoch, in which witnesses commit, reveal and agree on a **close value**; a **close
  certificate** is that value with precommits worth a quorum. Its state root is the **agreed state**.

## Encoding and names

- The protocol id is `intentic-ledger/1`. It is also the **tier marker**: a record carrying
  `"additionalType": "intentic-ledger/1"` is a consensus-tier record, and nothing else is.
- Everything hashed or signed is RFC 8785 canonical JSON (network-protocol's `canonicalBytes`), SHA-256, lowercase hex.
- A **ledger id** is `ni:///sha-256;<base64url>` of the genesis document's canonical JSON (RFC 6920). Every record and
  statement names its ledger, so nothing signed for one ledger is valid in a fork.
- Amounts are integer **uFAIRS** (one FairShare is 1,000,000), at least 1 and below 2^53. No floats anywhere: a number in
  a consensus record is an integer within `Number.MAX_SAFE_INTEGER`. Totals that may pass 2^53 (supply, issued,
  decayed, destroyed, burn scores) are decimal strings.
- Inclusion proofs (in a log, in a batch) are lists of standard padded base64 hashes, network-protocol's spelling;
  every other hash is lowercase hex.
- "Ascending" order of accounts, witnesses and ids is by their UTF-8 bytes.
- Keys and signatures are s2s/2's spelling: `{ "hsig": <unpadded base64url> }`, a public key 2,624 bytes (Ed25519's 32
  then ML-DSA-87's 2,592), a signature 4,691 bytes (64 then 4,627). The schemas hold both to those lengths (P6).

Every signature is hsig/1 over `intentic-sig/1 <domain>\n` and a message ([signing.ts](src/signing.ts)):

| Signer | Signs | Domain | Message |
| --- | --- | --- | --- |
| A witness, as its sandbox identity | batch headers | `s2s/2:ext` | `ext:intentic.network/ledger.batch\n` ‖ canonical header |
| A witness | commits, reveals, proposals, prevotes, precommits | `s2s/2:ext` | `ext:intentic.network/ledger.close\n` ‖ canonical statement |
| A personhood key | its key-chain entries | `intentic-ledger/1:entry` | canonical entry without `sig` |
| An operator (a personhood key) | its consent to run a witness | `intentic-ledger/1:operator` | canonical `{ v: 1, kind: "operator", ledger, witness, witnessKey }` |
| A log's author, as its sandbox identity | its log's checkpoints (network-protocol), checked here under the account's checkpoint key ([Checkpoint keys](#checkpoint-keys)) | `s2s/2:ext` | `ext:intentic.network/log.checkpoint\n` ‖ canonical `{ body }` |

Root keys (hsig-root/1) sign identity documents, never anything on the ledger: a witness is known here by its hsig/1
key, which its identity document vouches for. A witness signs through its host's extension signing door
(`@intentic/sandbox-contract`'s `signExtensionPayload`), so it never holds its key, and no witness signature verifies as
anything the core signs. A personhood key is never a sandbox's key: it is generated and kept by the person's own client.

## Genesis

A ledger starts from a genesis document ([params.ts](src/params.ts) `GenesisSchema`), never signed: its hash is the
ledger's name, which every node pins. It holds:

- `startsAt` (when epoch 0 begins), `core` (the ledger-core release that runs the rules) and `params`;
- `founders`: 1 to 16 personhood accounts with their keys, whose rights end at handover ([Governance](#governance));
- `witnesses`: 7 to 64 `{ witness, key, operator }`, the sets of epochs 0 and 1, sharing the weight equally under the
  operator cap, each a candidate from the start;
- `verifiers` and `eras`, the first lists Legislation later changes;
- `allocations`: opening balances (issued, so counted in the supply); one to a log account carries the account's
  `checkpointKey`, which the genesis state pins, so the account writes without registering first;
- `document`: the founding text, as a blob.

The genesis document must name between `witnessesMin` and `witnessesMax` witnesses, each witness and founder once, and
allocate to each account at most once (two allocations could add up past the balance cap). The
**genesis state**, from which epoch 0 starts, is:

- an `account` leaf for each founder (with its `key`) and each allocated account (balance its allocation; height 0, held
  0, nothing pending, not blocked, counting by no tag), and a `checkpoint-key` leaf at height 0 for each log account
  allocated to;
- a `candidate` leaf for each genesis witness: its key and operator, active, score floor(`scoreMax` / 2);
- `set:0` and `set:1`: the genesis witnesses weighted by `capWeights` with a raw weight of 1 each;
- `rules`: the parameters, verifiers, eras, core and founders, no laws waiting;
- `supply`: issued the sum of allocations, nothing decayed or destroyed, no counting persons.

## Records

Consensus-tier records are schema.org JSON-LD like every network record, with one difference: each profile is
**strict**. A field the profile does not name is refused, so a record holds only amounts, enums, epochs, hashes,
references and keys: never a name, a national id, a birth date, a nationality, a photo or any free text
([records.ts](src/records.ts)). Words a law needs live in a blob (`ni:///sha-256;…`) that any node may serve or stop
serving; the ledger holds the hash. A profile changes only by an upgrade law.

Every record carries `@context: "https://schema.org"`, the tier marker, `ledger`, `previous` (the id of the entry before
it in the chain, absent at height 1) and, past the free quota, `fee` (uFAIRS destroyed).

| `@type` | Written by | Means | Debit |
| --- | --- | --- | --- |
| `MoneyTransfer` | either kind | `amount` to `recipient` (an account). Accepted only while the `transfers` parameter is on: **off at genesis** | amount + fee |
| `BurnAction` | either kind | destroys `amount`; adds the same to the burn score of `registry` (a log account) and of `object` (a work, by entry reference). Neither score can be spent or moved | amount + fee |
| `VoteAction` | personhood | a ballot, `actionOption` yes, no or abstain, on the proposal `object` (`ni:///sha-256;` of the proposal's entry id bytes) | fee |
| `Legislation` | personhood | a proposed law: `legislationType` and `changes` ([Governance](#governance)), its words as `document` | fee |
| `PersonhoodAttestation` | log (a listed verifier) | `{ era, ns, tag, holder, verifier, method, assurance, notBefore, notAfter }` ([Personhood](#personhood)) | fee |
| `PersonhoodRevocation` | log (the same verifier) | withdraws one of its attestations, with a `reason` code | fee |
| `RegisterAction` | log | offers the registry as a witness: `agent` (the operator's personhood account), `witnessKey`, `actionStatus` Active or Completed, `operatorSig` | fee |
| `AuthorizeAction` | log | registers the account's checkpoint key, or rotates it: `checkpointKey`, the hsig/1 key its later checkpoints are signed with ([Checkpoint keys](#checkpoint-keys)) | fee |

**Naming.** The owner's sketch called registries "TradeAction registries"; schema.org's `TradeAction` is buying and
selling goods, which none of this is. Transfers are `MoneyTransfer`, as in Atlas. A burn is our own `BurnAction`:
schema.org has no action that destroys money, and Atlas's burn (a `MoneyTransfer` to the registry) would make the burnt
shares the registry's to spend. Issuance is no record: the close applies it. `TrustAllocation` stays on the social tier
until it weights something on the ledger, when an upgrade law gives it a profile.

**Never sealed, never erased.** network-protocol refuses to seal a record carrying the tier marker, refuses one found
sealed, and refuses an entry whose `erases` names one it can see. A `del` of its key hides it from the social tier and
undoes nothing here.

A log account writes each type at a fixed record key, so its log cannot hold two live versions: transfers and burns at
time keys; an attestation at `targetRkey("<era>/<ns>/<tag>")`; a revocation at `targetRkey(<attestation uri>)`; a
registration and a checkpoint key at `targetRkey(<ledger id>)` ([records.ts](src/records.ts) `LOG_KEY_RULES`).

## Account chains

An account's chain is its entries in height order, each naming the one before in `previous`.

- **A log account's chain** is the puts of tier-marked records in its intentic-network/2 log, in log order. Each entry is
  shown as a `LogEntryProof` ([entries.ts](src/entries.ts)): the entry, the author's checkpoint (signed by the
  account's checkpoint key in force at the entry's place, [Checkpoint keys](#checkpoint-keys)), its inclusion proof,
  and a consistency proof from the checkpoint the account's head was certified at (the state's `anchor`), so a witness
  sees the log only grew. A tier-marked record anywhere else (a `del`, a sealed body) is no entry.
- **A personhood account's chain** is key-chain entries `{ v: 1, account, key?, record, sig }`, signed whole with the
  account's key. `key` is the public key, carried until the agreed state holds it; `account` must be
  `ph:` and SHA-256 of that key's raw bytes. Once the state holds a key, `key` must be absent or equal to it.

An `account` leaf is created, with nothing in it, the first time anything touches the account: an attestation naming
its key as holder (which sets `key`), its first entry carrying `key`, or a credit.

An entry is **valid** at its place when all of these hold; an honest witness checks every one before voting, and a
close applies a certified entry that fails one as a **no-op**: it takes its height and moves nothing, not even its fee.

1. It parses: the record under its profile, the entry's form under its schema, every signature and proof verifies.
2. `ledger` is this ledger; its type is one its account kind may write ([Records](#records)); a log entry sits at the key
   its type's rule gives.
3. `previous` is the id at height − 1 (absent at height 1).
4. Its debit (amount + fee) is at most what the account can spend at its place: the agreed balance at the epoch's start,
   less the debits of the entries between the agreed head and it. An entry the last close left pending is paid from
   its held reserve instead.
5. `fee` is at least `requiredFee` for its place: n = its height − the height of the agreed head its certifying epoch
   started from − 1, the standing judged in that same agreed state ([Spam](#spam)).
6. Its type's own rule holds: transfers on and `recipient` not the sender; a burn at least `minBurn`; a ballot by a
   counting person on an open proposal; a law by a counting person or a founder; an attestation, revocation or
   registration as its section says; an `AuthorizeAction` naming a key other than the one in force.

A log entry whose checkpoint the account's checkpoint key in force did not sign is not invalid in this sense but no
entry of the account at all: no honest witness votes for it, and the close neither applies nor holds it, even
certified ([Checkpoint keys](#checkpoint-keys)).

### Checkpoint keys

A log entry is a record in its author's log, and what makes it the author's is the checkpoint it is shown under: the
inclusion proof only says the entry is in some tree with that origin, which anyone can build. So the state pins, for
each log account, the hsig/1 key its checkpoints are signed with: the `checkpoint-key:<account>` leaf, `{ key, height }`,
height being the entry that set it (0 from genesis). The signature is the one a sandbox makes over its log's checkpoints
(network-protocol): domain `s2s/2:ext`, message `ext:intentic.network/log.checkpoint\n` ‖ canonical `{ body }`
([signing.ts](src/signing.ts) `checkpointSignedBy`). Checked against a key in the state with the hsig/1 verifier, it
gives every node the same answer, which the identity each host pins for an author does not (P2), so both witnesses and
the close check it. Personhood accounts are unchanged: their key-chain entries are signed whole by the key the account
is.

- **The key in force** at a place in a chain is the state's pin, replaced by each `AuthorizeAction` applied validly
  before that place, in chain order. A rotation and the entries above it can therefore be certified and applied in one
  epoch: witnesses follow the chain they know (the agreed head and the certificates of the epoch they hold) and the close
  follows the chain it applies, so both find the same key at every height. An `AuthorizeAction` applied as a no-op (its
  fee short, say) rotates nothing.
- **Registration.** A log account with no key in force is **unregistered**. Its first entry must be an `AuthorizeAction`
  naming its key, shown under a checkpoint that key signed (it proves it holds the key); witnesses refuse anything else
  with `unregistered`. The ledger has no earlier key to check that first one against, so it rests on each witness's
  host, whose own checkpoint check holds it to the identity the host pinned for the author (trust on first use); a
  genesis allocation to a log account pins its key from the start instead. Every log account registers before anything
  else: a registry before its `RegisterAction`, a verifier before its attestations, a genesis witness before writing an
  entry.
- **Rotation.** An `AuthorizeAction` by an account with a key in force names the next key, and is shown under a
  checkpoint the key in force signed, as s2s/2 accepts an identity's key change signed by the current key
  (`classifyIdentityChange`). Naming the key already in force is `not-allowed`. Once it is applied, the account's
  later entries must be shown under checkpoints the new key signed: an entry above it under the old key is refused
  (`signature`) and never applied. The leaf holds the last key applied and its height.
- **Recovery.** There is no recovery key: a lost checkpoint key leaves the account unable to write, and only the key in
  force can rotate it ([Open questions](#open-questions)).
- **What the author does.** A sandbox puts the rotation in its log and shows it under a checkpoint its old key signed,
  then signs with the new key; so it rotates its ledger key while its host still signs with the old one, or keeps a
  checkpoint the old key signed that covers the rotation.
- **An unregistered account's residue.** One faulty witness can make up a registration for any unregistered account
  (a key of its own, a checkpoint it signed), so the close holds nothing for an account with no key in force: a single
  revealed vote would otherwise hold the made-up registration and block the real one every epoch. The price is that a
  registration's certificate that no listed reveal of its own close shows is void, not lodged late: the owner asks for
  it again in the next epoch. That is the one exception to P1a and to nothing being lost at the boundary, and it
  matters only to an owner that equivocates over its own registration.

## Certification

### What an honest witness votes for

A witness of epoch e votes for entry x of account a only if all hold:

1. It is a member of the epoch's set, it has the close of e − 1, and its clock is before the epoch's end.
2. x is valid ([Account chains](#account-chains)). For a log account, its checkpoint verifies twice: under the identity
   the witness's host pinned for the author (the host's checkpoint verifier), and under the account's checkpoint key in
   force at the head of check 4 (the state's pin, replaced by rotations in the chain it knows; with none, x must be the
   account's registration, signed by the key it names) ([Checkpoint keys](#checkpoint-keys)).
3. a is not `blocked` in the agreed state (refused as `pending`), and the witness has not frozen a this epoch.
4. x builds on the head it knows: the agreed head, extended by certificates of epoch e it holds, and by a late
   certificate of e − 1 for an entry building on the agreed head of an account the last close left entries pending for,
   whether or not the leaf lists that entry (a certify request carries the missing ones as `chain` links). That entry is
   paid from the held reserve.
5. It has voted for no other entry at x's height of a in epoch e.
6. If the last close left one entry of a pending and the known head is still the agreed one, x is that entry. If it
   left two or more (the owner equivocated), it votes for none at that height this epoch: only a late certificate
   can resolve them.

Checking takes time (signatures verify asynchronously), so a host may judge two requests at once. Recording a vote
(`castVote`) checks 1, 3, 4 and 5 again in the same step that records it, and refuses a judgement the witness's state
has moved past: without that, two requests for different entries at one height, judged before either vote was
recorded, would both be voted for. A signed batch joins the chain only as its next link over the votes still open, so
two overlapping seals cannot leave two batches of one number.

"Counts" for a witness of epoch e means counts at epoch e in the agreed state it started from
([Personhood](#personhood)).

**Owner equivocation.** A witness that sees two different entries of one account naming the same `previous`, each of
which parses and carries the owner's valid signature or log proof, freezes the account for the rest of the epoch: it
votes for nothing of it. Validity at the entries' place is not asked: the owner signed both, which is the offence. A
witness that already voted for one and is asked for the other refuses with `conflict` and passes the pair on as an
`OwnerEquivocation` so others freeze too. Certificates already formed stand, and P1 means at most one of the two can
have one.

### Batches and certificates

A witness puts each vote it decides to cast into its current batch and, at `batchMaxMs` or `batchMaxVotes`, signs the
batch's header: `{ v, kind: "batch", ledger, epoch, witness, number, count, root, previous? }`
([witness.ts](src/witness.ts)).
`root` is the RFC 6962 root over the votes' leaves (0x00 and the vote's canonical JSON); `number` counts from 0 in each
epoch; `previous` is the hash of the batch before, so a witness's batches of an epoch are one hash chain, which its
reveal commits to. One 4.7 KB signature then covers thousands of votes.

A **vote** is `{ v, kind: "vote", ledger, epoch, account, height, entry, previous?, anchor? }`; `anchor` is a log
account's `{ seq, size, root, key }`: the entry's position, the checkpoint the request showed it in, and `hashOf` the
checkpoint key that signed that checkpoint (the key in force where the witness voted). Votes combine into a
certificate only when their bytes are identical, so a client sends the same request body to every witness. For holding
and freezing, votes are about their `entry`: votes with different anchors are votes for the same entry.

A **certificate** is a vote and, for each signing witness in ascending order, `{ witness, batch, sig, index, proof }`:
the witness's signed batch header and the vote's inclusion proof in it. Witnesses batch independently, so each part
carries its own header and path, and every part proves the same vote. It is valid under the epoch's set when every
signer is a member, every batch is the signer's own for that ledger and epoch, every proof places the vote in its batch,
every header signature verifies, and the signers' weights reach a quorum (`checkCertificate`). A witness that wants to
exchange many certificates sends the **compact** form, each part naming its batch by hash, with the signed headers once
beside them.

### The doors

A witness serves these at `/door/intentic.network/ledger/1/` (bodies in [witness.ts](src/witness.ts) and
[close.ts](src/close.ts)):

| Door | Body → answer |
| --- | --- |
| `POST certify` | `CertifyRequest` `{ v, ledger, epoch, entry, chain }` → `{ ok: true, vote, signature }` or `{ ok: false, reason }` |
| `POST lodge` | `LodgeRequest` (certificates with their entries) → accepted ids and refusals |
| `GET certificates?epoch=&after=` | the compact certificates and signed headers it holds, paged (signaling) |
| `POST equivocation` | an `OwnerEquivocation` |
| `POST close` | one signed close statement, gossiped among witnesses |
| `GET close?epoch=` | every signed close statement it holds for the epoch |
| `GET inputs?epoch=&witness=&cursor=` | the `Inputs` behind a reveal, its own or one it fetched, paged |
| `GET closes?from=` | close certificates from an epoch on |
| `GET state?epoch=&key=` | a `StateProof` under that epoch's close |
| `POST evidence` | an `Evidence` item |

A certify answer leaves once the batch holding the vote is signed, within `batchMaxMs`. A request for an entry the
witness already voted for this epoch gets the same vote and signature again. Refusal reasons are a closed list
(`REFUSALS`), one per failed check:

| Reason | Check | Reason | Check |
| --- | --- | --- | --- |
| `not-a-witness` | not in the epoch's set | `frozen` | the account is frozen (owner equivocation) |
| `wrong-epoch` | the request names another epoch | `pending` | the account is blocked (check 3), or its pending rule (check 6) |
| `closing` | the epoch has ended, or the last close is not in | `uncovered` | the debit is not covered |
| `unknown-ledger` | another ledger | `fee` | the fee is short |
| `malformed` | does not parse | `transfers-off` | a transfer while transfers are off |
| `proof` | an inclusion or consistency proof fails | `not-allowed` | the type or its rule is not for this account |
| `signature` | a signature fails, or a log entry's checkpoint is not signed by the account's checkpoint key in force | `not-counting` | voter, proposer or operator does not count |
| `not-head` | `previous` is not the known head | `verifier-cap` | the verifier's cap is spent this epoch |
| `conflict` | it voted for another entry at that height | `proposal-closed` | the proposal is not open |
| `unregistered` | a log account with no checkpoint key in force, for anything but its registration | `busy` | the witness is overloaded; ask again |

The owner's client sends a certify request to every witness of the epoch, assembles the certificate once the votes it
gets back reach a quorum, and lodges it with every witness. It is final then: P1 says no conflicting entry will ever be
certified or applied. A recipient checks the certificate against the epoch's set, itself provable from the state.

## Epochs and reconfiguration

Epoch 0 starts at `startsAt`. Epoch e ends at the previous close's `closedAt` plus `epochMs` (epoch 0 at `startsAt`
plus `epochMs`), so epochs slide by the minutes a close takes rather than piling up empty epochs after a halt.

```dag
{ "title": "Around one boundary", "direction": "LR",
  "nodes": [
    { "id": "cert", "label": "Epoch e: certify", "note": "set(e) votes", "accent": "2" },
    { "id": "stop", "label": "Stop", "note": "no votes for e", "accent": "neutral" },
    { "id": "close", "label": "Close e", "note": "applies, holds, picks set(e+2)", "accent": "3" },
    { "id": "next", "label": "Epoch e+1", "note": "set(e+1); late certificates of e lodged", "accent": "2" },
    { "id": "close2", "label": "Close e+1", "note": "applies or drops what e held", "accent": "3" }
  ],
  "edges": [ { "from": "cert", "to": "stop" }, { "from": "stop", "to": "close" }, { "from": "close", "to": "next" }, { "from": "next", "to": "close2" } ] }
```

- **Stop the world.** At its clock's end of epoch e a witness stops voting for e and refuses certify requests with
  `closing` until it has the close of e. Votes are per epoch; entries are not. An entry not certified in e is simply
  requested again in e + 1.
- **In flight at the boundary.** A certificate of e that no revealing witness showed is not lost: an honest witness in
  its quorum voted for it and revealed that vote (quorums intersect in an honest witness), so the close sees the vote
  and leaves the entry **pending**, holding its debit. During e + 1 the certificate may be lodged late (the **lodging
  window**: a certificate of e − 1 counts only for an entry building on the agreed head of an account the last close
  left entries pending for), or the witnesses of e + 1 may certify the same entry again. The close of e + 1 applies it
  either way. If neither happened, that close releases the reserve; it holds the entry again only if it saw new votes
  for it in e + 1 and the account was not blocked (an equivocation is never held twice). A certificate older than its
  window is void, which is why a client lodges every certificate at once.
- **Who witnesses.** The set of epoch e + 2 is computed at the close of e, from what that close agreed (burns, scores,
  registrations, evidence). The set is therefore known a full epoch before it acts, and the sets of epochs 0 and 1 are
  the genesis witnesses with equal shares of the weight. A stored set never changes: evidence keeps a witness out of
  sets computed after it, so a light client can trust `set:<e>` once it is proven. The old set closes its own epoch;
  the new one starts from the close certificate the old one signed. Nothing hands over mid-epoch.

## The close

### Commit, reveal, inputs

Every witness of epoch e, once it has stopped:

1. **Signals** for up to `commitMs` from the epoch's end: fetches certificates it lacks from the other witnesses
   (`GET certificates`), so its reveal misses less.
2. **Commits**: signs `{ v, kind: "commit", ledger, epoch, witness, digest }`, `digest` being hashOf(its reveal), and
   gossips it. It cannot change its reveal after, nor shape it on anyone else's.
3. **Reveals**, once commits worth a quorum arrived or `commitMs` passed since the epoch's end: signs `{ v, kind:
   "reveal", ledger, epoch, witness, salt, batches, last?, certificates: { count, root }, state, evidence, at }`.
   `batches` and `last` commit to its whole batch chain (every vote it signed in e); `certificates` is
   `certificatesCommitment` of the certificates it holds: how many, and `certificateSetRoot` (RFC 6962 over each id's
   32 raw bytes, ascending) of their hashes in the compact form it serves them, so the signers of each are fixed too;
   `evidence` lists the evidence it serves by hash, only items about e or e − 1 (the ones the close takes) and at most
   16; `state` is the root the close computation gives from its own inputs alone ([Scoring](#scoring)); `at` is its
   clock. It serves the inputs behind the reveal at `GET inputs`: its batches with their votes, the headers its
   certificates cite, the certificates, a body for each of its votes and certificates (the entry, shown where the vote's
   anchor says), and the evidence its reveal lists.

### The close value

A close value is `{ v, kind: "close", ledger, epoch, previous?, reveals, state, closedAt }` ([close.ts](src/close.ts)):
`reveals` lists committed reveals by witness, worth a quorum together; `previous` is the hash of the last close value;
`closedAt` is the weighted median of the listed reveals' `at` (`weightedMedian`), so faulty clocks cannot move it outside
honest ones. `state` is what the following computation gives from the previous agreed state S and the inputs of the
listed reveals, and nothing else may change it:

1. **Collect.** V is every vote in the listed witnesses' batches (each batch signed, numbered 0 to `batches − 1`,
   chained, its last header hashing to `last`). C is every valid certificate in their inputs (of epoch e, or of e − 1
   for an entry building on the agreed head of an account S left entries pending for), plus every vote whose identical
   copies in V carry a quorum's weight. Entry bodies come from the inputs. A reveal whose inputs do not match it (batch
   count and head, certificate count and root), whose inputs lack a matching body (same entry, account and `previous`,
   and for a log entry placed in the vote's anchor) for one of its votes or certificates, whose inputs hold anything
   that does not verify, or whose `at` is earlier than the epoch's end less `clockToleranceMs` cannot be listed: no
   honest witness prevotes a value that lists it. The commitments and the bodies rule together make a reveal's digest
   fix everything the computation reads, so every node that verifies a reveal computes the same thing from it (P2): a
   body served to one node and withheld from another would otherwise hold an entry for the first and not the second.
   Where one entry is certified by votes with different anchors, the account keeps the anchor of the smallest vote id.
   A log entry's body is checked by its hash (the vote's `entry`), by its checkpoint (it names the account's log and
   the anchor's size and root, and the inclusion proof places the entry at the anchor's `seq` under it), and by the
   checkpoint's signature under the key the anchor names: the account's `checkpoint-key` in S, or the `checkpointKey`
   of an `AuthorizeAction` of the account whose body a vote or certificate of the same reveal names (a registration or
   rotation certified earlier in the epoch). A key in S or in the reveal and the hsig/1 verifier give every node the
   same answer (P2); the identity each host pinned for the author is local and enters nothing here. So a faulty
   witness's vote for an entry it made up for a log account either makes its reveal unlistable (its anchor names a key
   that did not sign the checkpoint, or that neither S nor the reveal holds) or names a key of its own making (brought by
   a made-up `AuthorizeAction`), which is never the key in force where steps 2, 3 and 5 look.
2. **Resolve the pending,** for each account S left entries pending for, in ascending order: if C certifies an entry
   building on its agreed head (of e, or late, of e − 1; listed in `pending` or not), apply it, paid from the reserve
   without judging it again (step 5 judged it when it was held; a debit above the reserve would be a no-op, and cannot
   happen while the rules hold); release the rest of the reserve to the balance either way.
3. **Follow each chain:** from the head, repeatedly apply the child entry C certifies for epoch e. Two certified children
   means a third or more was faulty: apply the smaller id, and every witness that signed both is convicted as by
   `double-vote` evidence in step 8. Debit amount and fee in chain order; a certified entry that is not valid at its
   place is a no-op. Here and in step 2 a log account's child counts only if its vote's anchor names the checkpoint
   key in force at its place ([Checkpoint keys](#checkpoint-keys)); a certificate naming another is dropped, whatever
   its weight. An `AuthorizeAction` applied validly moves the key from the next height on, and the account's
   `checkpoint-key` leaf holds the last key applied with its height.
4. **Credit,** in ascending (sender, height) order: a transfer's amount to its recipient; a burn's amount to the burn
   score of its registry and its work and to `destroyed`; every fee to `destroyed`. A balance above `BALANCE_MAX`
   (2^53 − 1) keeps the cap and the excess is destroyed.
5. **Hold:** for each account, the entries with a vote in V, whose bodies are in the inputs, that build on the new head,
   are valid there (judged in S, as a witness of e judged them), and whose debit the balance after credits covers,
   become pending. `held` is the largest of their debits, moved out of the balance; if two or more are pending the
   account is `blocked` for the next epoch. The leaf lists at most `PENDING_KEPT` (8) of them, the smallest ids; the
   rest still count for `held` and `blocked`, and a late certificate may still resolve them (step 2). An account S left
   blocked that this close did not resolve holds nothing: honest witnesses voted for none of its entries during e, and
   an equivocation is never held twice. A log entry is held only if its vote's anchor names the key in force at the new
   head, and a log account with no key in force holds nothing: a registration is applied when certified, or not at all
   ([Checkpoint keys](#checkpoint-keys)).
6. **Records' effects,** in the order of step 3: attestations and revocations ([Personhood](#personhood)), registrations,
   ballots and proposals ([Governance](#governance)).
7. **Laws:** tally proposals whose voting ended at e; laws taking effect at e + 1 enter the `rules` leaf, in ascending
   order of the close that passed them, then of their entry id. Steps 8 to 10 still run under the rules in force during
   e: a law entering the leaf here first governs the close of e + 1.
8. **Witnesses:** update scores ([Scoring](#scoring)), then apply evidence (a convicted witness ends the close at score
   0, whatever its reveal earned), and compute the set of e + 2 ([Weights](#weights)).
9. **Issuance and decay,** for every account, with `closeBalance`: keep `floor(b × (k − 1) / k)` (k =
   `equilibriumEpochs`), then add `incomePerEpoch` if the account counts in the `person` namespace at epoch e in the
   state after step 6, with the verifiers and eras in force during e. Held reserves do not decay.
10. **Ranks and supply:** the top 1,024 registries and works by burn score; the supply leaf, whose `persons` counts the
    accounts counting in `person` at e + 1 in the state the close leaves; and the electorate of each proposal this close
    opened, the same count.

Steps 2–5 are the certification model (`certify.qnt`), which checks P1, P3 and P4 for every choice of listed reveals.

### Agreeing on the close

Witnesses agree by Tendermint (Buchman, Kwon and Milosevic 2018, Algorithm 1), weighted, on close values
([close.ts](src/close.ts)): rounds of propose, prevote and precommit, with locks and `validRound`. The proposer of round r
is the epoch's members ordered by SHA-256 of `{ ledger, epoch, witness }`, taken in turn (`proposerOf`). An honest
proposer offers its valid value if it has one, else a value listing every committed reveal whose inputs it has fetched
and checked. Timeouts are `proposeMs`, `prevoteMs` and `precommitMs`, each plus `roundStepMs` per round; round 0 starts
`revealMs` after the witness revealed, so reveals have time to arrive.

**Validity is deterministic.** A witness prevotes a proposal only after fetching the inputs of every listed reveal,
checking each commit and reveal signature, and recomputing `state` and `closedAt` byte for byte (P2). A witness that
cannot fetch an input prevotes nil and keeps fetching: that is the **signaling** between rounds, and the next round
retries with what it found. Nothing local (a clock, a view of the network) enters validity, which is what lets
Tendermint guarantee a decision once the network is synchronous. So a witness never refuses a value for good over
something that may still arrive: a copy of a reveal's inputs that does not verify (a relay may have damaged it) is
dropped and the reveal fetched again, a reveal whose commit has not arrived waits for it, and a reveal is listable when
any commit its witness signed names its digest (a witness that signed two commits has double-closed, and which one
reached a node first must not decide that node's verdict). A value that lists a witness twice, or out of order, is
refused.

**Counting and gossip.** A tally counts each witness once per value: a witness that signed two prevotes (or two
precommits) in one round counts toward both values, as the paper counts messages, and its pair is `double-close`
evidence. Counting only the first statement of each slot would let an equivocator split honest witnesses that saw
different halves, so that none reaches a quorum; counting both is still safe, since two quorums overlap by more than a
third of the weight and so in an honest witness, who signs one statement per slot. Tendermint's liveness also assumes
gossip: what one honest witness received, every honest witness eventually receives. So a witness passes on every valid
proposal, prevote and precommit of the current close the first time it receives it, and until it decides it resends
its own commit, reveal and statements of the last two rounds, the current round's proposal, and the prevotes that
justify that proposal's `validRound`, which a witness that missed them needs before it may prevote it.

A witness decides a value on precommits worth a quorum in one round. The **close certificate** is `{ value, round,
precommits }`, each precommit `{ witness, sig }` over `{ v, kind: "precommit", ledger, epoch, round, witness, value:
closeValueId }` (`checkCloseCertificate`). Epoch e + 1 begins for a witness when it holds the close certificate of e.

**Why not "two thirds on one root".** The brief's close ended when witnesses worth two thirds revealed the same root.
Witnesses' views differ honestly (a certificate lodged with some and not others), so the roots differ exactly when it
matters and nothing decides. Taking the deterministic union of a quorum's inputs and agreeing on it once keeps the
intersection argument (every certified entry is in any quorum's union) and always decides under synchrony.

### Scoring

At the close of e, for each member w of set(e), with its score clamped to 0 … `scoreMax` after:

- its reveal is listed and its `state` is not the root the close computation gives for a close value listing that
  reveal alone: − `scoreWrong` (a provably wrong statement). That single computation is the same steps 2 to 10, except
  that it judges no reveal wrong (it would otherwise need its own result to score itself), and it is also what an
  honest witness reveals as `state`;
- listed, and m entries the close applied in steps 2 and 3 appear in neither a certificate nor a vote of its own
  inputs: − min(m, `scoreMissingCap`) (missing data);
- listed, and m is 0: + `scoreExact`;
- not listed: − `scoreAbsent`.

Inputs w had that others lacked cost w nothing: the union takes them. A new candidate starts at floor(`scoreMax` / 2).

## The state

The agreed state is one SHA-256 sparse Merkle tree ([state.ts](src/state.ts)), 256 levels deep. A leaf sits at
SHA-256 of its key's UTF-8; its value is a strict JSON shape.

- leaf node: SHA-256(0x00 ‖ key hash ‖ SHA-256(canonical value)); inner node: SHA-256(0x01 ‖ left ‖ right), except that
  two empty children make an empty node, 32 zero bytes;
- bit d of the key hash, most significant first, picks the side at depth d, 0 for left;
- a `StateProof` is `{ key, value | null, bitmap, siblings }`: the non-empty siblings from the root down, and a 256-bit
  map of which depths have one. `null` proves absence.

| Key | Leaf | Holds |
| --- | --- | --- |
| `account:<account>` | account | height, head, anchor, balance, held, pending, blocked, the tags it counts by, its key |
| `burn:registry:<log account>` | burn-score | total, the last `burnWindowEpochs` epochs' burns, and their sum (the score) |
| `burn:content:<entry uri>` | burn-score | the same for a work |
| `rank:registry`, `rank:content` | rank | the top 1,024 by score, ties by id |
| `tag:<era>/<ns>/<tag>` | tag | the attestations naming it and the one account it counts for, or null |
| `candidate:<log account>` | candidate | witness key, operator, active, score, jailed until |
| `checkpoint-key:<log account>` | checkpoint-key | the hsig/1 key the account's checkpoints are signed with, and the height of the entry that set it (0 from genesis) |
| `set:<epoch>` | set | members, weights, keys (kept for e, e + 1 and e + 2 after the close of e) |
| `rules` | rules | parameters, verifiers, eras, core version, founders, laws waiting to take effect |
| `proposal:<entry id>` | proposal | proposer, kind, its `changes` (the close that passes it needs them, and the record is not in the state), voting epochs, yes, no, abstain, electorate, status |
| `ballot:<entry id>/<voter>` | ballot | a person's current ballot on a proposal, and the account that cast it; `voter` is `tag:<era>/person/<tag>`, the person tag it counted by ([Governance](#governance)) |
| `attestation:<entry uri>` | attestation | the era, namespace, tag and holder of a live attestation: a revocation names the attestation by entry, and the close finds its tag leaf here |
| `supply` | supply | issued, decayed, destroyed, supply, counting persons |

**Light clients** (P5) trust the ledger id. They fetch the genesis document (its hash is the id) and compute sets 0 and 1
as the genesis state does; from then on, the set of epoch e is the `set:<e>` leaf of the close of e − 2. A client walks
one close certificate per epoch (about 91 KB with 21 witnesses: 14 precommits, each signature 4,691 bytes and 6,255 in
base64url), checking each against its set, its ledger (a set does not name its ledger, and the same witnesses may sign
for two) and its `previous` against the last value's `closeValueId`, each signer counted once, then verifies any leaf
against the latest root (`verifyLightProof` takes the ledger id). A `LightProof` is a close
certificate and up to 64 state proofs under it.

## FairShares

Shares are **spend-only** at genesis: they can be burnt and pay fees, and move between accounts only once a parameter
law turns `transfers` on.

- **Issuance.** At every close, every personhood account that counts in the `person` namespace gets `incomePerEpoch`.
  The genesis `allocations` are the only other issuance.
- **Decay.** At every close every balance b becomes `floor(b × (k − 1) / k)`, in BigInt, before income. The equilibrium
  is about k × income: 1,000 × 10 FAIRS = 10,000 FAIRS, Atlas's equilibrium, with a decay of about 30% a year.
- **Destroyed:** burns, fees, and anything above the balance cap.
- **Conservation** (P3): `supply = issued − decayed − destroyed`, and the sum of all balances and held reserves equals
  it after every close.

Atlas applied transfers without a balance check, kept a sheet per registry in local ingest order, let guides measure
burns from their own views, and used floats. Here a debit is certified only if the agreed balance covers it, there is one
agreed state, everyone reads the same burn totals, and every rule is integer arithmetic with its rounding written down.

## Personhood

A `PersonhoodAttestation` is a listed verifier's word that a fresh personhood key (`holder`) belongs to one person who is
unique within namespace `ns` for era `era`. `tag` is a threshold-OPRF output over `ns` and the person's canonical id,
keyed per era by a committee: so a person gets the same tag from any verifier in an era, and different tags in different
namespaces and eras. Nothing else about the person is on the ledger, and neither is the committee's public key.

- **Namespaces.** `person` counts for issuance, ballots, proposals and the free quota; `operator` lets a person run a
  witness. A person holds a different key in each, so their witness and their ballots cannot be linked. An account
  attested in one namespace is not attested in another (the later attestation is a no-op).
- **Eras** come from Legislation: `{ era, fromEpoch, toEpoch, committee, threshold }`, at most 731 epochs (two years),
  never overlapping. The committee is named by account, chosen apart from the verifiers, about 5 of 9; an era's tags
  count only while its committee has at least three members (`ERA_COMMITTEE_MIN`).
- **Verifiers** come from Legislation: `{ account, ns, capPerEpoch, maxAssurance }`. An attestation counts only if its
  verifier is listed for its `ns` now, its `assurance` is at most the verifier's, `[notBefore, notAfter]` lies within its
  era, and it is among the verifier's first `capPerEpoch` attestations certified that epoch. A removed verifier's
  attestations stop counting at once.
- **Counting at epoch t in a state X:** an account counts in a namespace if X has a tag leaf counting for it whose era
  covers t, whose attestation's dates cover t, whose verifier X lists for the namespace, and whose era's committee has
  at least three members. The close of e uses t = e and the state after its step 6; a witness of e uses t = e and the
  agreed state it started from.
- **The tag leaf** lists every attestation of a tag; a re-put by the same verifier for the same holder replaces its
  line, and a ninth holder is a no-op. It counts for one account: the only one, or the one whose best assurance is
  strictly higher than every other account's. Two accounts with the same tag and the same best
  assurance are **contested**: the tag counts for neither until a re-verification with a stronger method attests one of
  them. Never first come, first served. "Stronger" is the assurance level (low, substantial, high), not `method`, which
  is a label.
- **Revocation.** The attesting verifier writes a `PersonhoodRevocation` with a reason code (`key-lost`, `fraud`,
  `duplicate`, `holder-request`, `verifier-error`, `superseded`); the attestation leaves the tag leaf.
- **The holder key** is fresh: never a sandbox's identity key, never a witness key (an attestation naming a candidate's
  key is a no-op), and never in a record beside anything bound to the holder's domain.

The verifier and OPRF details are the identity research's; this tier needs only the record above.

## Witnesses

### Candidacy

A registry, once it has registered its checkpoint key ([Checkpoint keys](#checkpoint-keys)), offers to witness with a
`RegisterAction`: its operator's personhood account (`agent`), the hsig/1 key it signs with (its sandbox identity key,
`witnessKey`), and `operatorSig`, the operator's signature over
`{ v: 1, kind: "operator", ledger, witness, witnessKey }`, checked with the operator's key from the state. Putting it
again changes the key or, with `CompletedActionStatus`, withdraws.

### Weights

At the close of e, the set of e + 2 is:

1. **Eligible:** active candidates, not jailed at e + 2 (a witness is jailed at t while its `jailedUntil` ≥ t), whose
   operator counts in the `operator` namespace at e (in the state after step 6, as income is counted), with a score
   above 0 after step 8's scoring and evidence, and a registry burn score above 0. The burn score at the close of e is
   the sum of the burns applied by the last `burnWindowEpochs` closes, this one included.
2. **Raw weight:** burn score × score (BigInt). Burns are Atlas's measure of a registry's standing; the score is how well
   it has witnessed.
3. **Chosen:** the top `witnessesMax` by raw weight, ties by account. If fewer than `witnessesMin` are eligible, or fewer
   than `witnessesMin` keep a weight after step 4, set(e + 2) is set(e + 1) **carried**: its members less those jailed at
   e + 2, their weights shared again over 10,000 by `capWeights` with their old weights as raw weights (in proportion,
   under the operator cap: shared in plain proportion, members held at the cap would grow past it), or set(e + 1)
   unchanged if every member is jailed. So the genesis set stands until enough registries have earned burns, and evidence still removes a witness
   from it. (Carrying set(e + 1) whole would keep a convicted witness signing for as long as too few registries have
   burns: a third of the weight caught double-voting would stay in every set after.)
4. **Shared:** `capWeights`: 10,000 shared by raw weight with no operator above `operatorCapBps` (10%), raised to
   ceil(10,000 / operators) when too few operators fit under it. Over-cap operators are fixed at the cap and the rest
   re-shared until none is over; each share is Hamilton's apportionment (floors, then the largest remainders, ties to
   the earlier). A witness whose share rounds to 0 is left out.

### Accountability

Evidence is what no honest witness can produce ([close.ts](src/close.ts)): `double-vote` (two votes at one height of one
account in one epoch), `double-batch` (two batches with one number), `hidden-batch` (a signed batch its reveal left out)
and `double-close` (two different statements in one close slot). A witness posts it to `POST evidence`, and the next
reveals list it (a witness lists only evidence the close of its epoch takes, at most 16 items: anything else would make
its own reveal unlistable). Each item is checked on its own terms, not only by its schema: two copies of one statement
convict no one. The close of e takes evidence about epochs e and e − 1 (whose sets it still holds): it sets the
witness's score to 0 and its `jailedUntil` to the later of its current value and e + `jailEpochs`, so the same offence
twice changes nothing. A jailed witness is left out of every set computed from then on (from e + 2); the sets already
stored stand.

If a third or more of the weight certifies two conflicting entries, the two certificates name their signers: at least a
third of the weight signed both, which is a `double-vote` against each. A close that hid a certified entry needed a
witness that left a batch out of its reveal: `hidden-batch`.

## Governance

Version 1 is one verified person, one vote, with public ballots cast by personhood keys: public but unlinkable to any
identity. Secret ballots (Semaphore-style nullifiers `H(secret, epoch)`) and trust-weighted delegation come later.

- **Proposals.** A `Legislation` by a counting person, applied at the close of e, takes ballots in epochs e + 1 to
  e + `votingEpochs`. Its electorate is the number of accounts counting in `person` at e + 1 in the state that close
  leaves (step 10).
- **Ballots.** A `VoteAction` by a counting person, applied while the proposal is open. A ballot is the person's, not
  the key's: it is kept under the smallest `person` tag its account counts by in the agreed state its epoch started
  from, and a later ballot under the same tag replaces the earlier one, whichever account casts it. A person who moves
  to a new key (a re-attestation at a higher assurance, or a lost key revoked and the tag attested again) therefore
  cannot vote twice on one proposal. A ballot stays counted if its voter later stops counting. (Across an era boundary
  a person's tag changes, so a proposal open across one could still take two ballots from one person; eras last up to
  two years and proposals `votingEpochs`.)
- **Passing,** at the close of its last voting epoch: yes + no + abstain at least ceil(electorate × `turnoutBps` /
  10,000), and yes above no; an `upgrade` or `handover` needs yes at least ceil((yes + no) × `supermajorityBps` /
  10,000).
- **Taking effect.** A passed law takes effect `activationDelayEpochs` after it passed (an upgrade at its own
  `activatesEpoch`, if later): the `rules` leaf after the close of epoch `activates − 1` holds it.

| Kind | Changes |
| --- | --- |
| `parameters` | any parameters, within the schema's bounds ([params.ts](src/params.ts)); a result with `witnessesMin > witnessesMax` is not applied |
| `verifiers` | adds and removes verifiers |
| `eras` | adds eras |
| `upgrade` | the ledger-core version (`{ version, sha256 }` of its release) and the epoch it activates; witnesses must run it from then |
| `handover` | empties `founders` |

**Founders** are named in genesis. Until a handover law takes effect, a law written by a founder passes when it is
applied, without a vote (bootstrapping verifiers, eras and parameters before anyone counts), and takes effect
`activationDelayEpochs` later like any law; founders may propose without counting and get the free quota. A handover
passes either by a founder or by a public supermajority, so founders cannot keep their rights against the people.
After it, nobody is special (P7).

## Spam

- A counting person, a founder before handover, a listed verifier and an active candidate (each judged in the agreed
  state the epoch started from) write `freeEntriesPerEpoch` entries an epoch without a fee. A verifier's attestations
  and revocations are free whatever their number: its cap bounds them.
- Every other entry carries at least `entryFee`, destroyed.
- An account with no shares can therefore write nothing beyond its quota, and an account that is no one's (no
  attestation) can only receive.

## Halting and resuming

Certificates and closes both need precommits or votes worth more than two thirds. With a third or more of the weight
gone, no certificate forms and no close decides: the ledger stops, without forking, since nothing in P1 depends on
timing. Logs, follows, posts and every social record carry on. When enough witnesses return, the pending close decides
(Tendermint's rounds simply continue), the next epoch starts at its `closedAt`, and owners request again what was not
certified. Votes are per epoch, entries are not, so nothing signed is lost. If the set is gone for good, only a new
genesis whose allocations copy the last agreed state can restart it (an open question below).

## Parameters

Defaults are `DEFAULT_PARAMS` ([params.ts](src/params.ts)); a law may change any within its bounds.

| Parameter | Default | Why |
| --- | --- | --- |
| `epochMs` | 1 day | the owner's choice: one close a day keeps close traffic small and issuance daily |
| `witnessesMin` / `witnessesMax` | 7 / 21 | 7 tolerates 2 faulty of equal weight; at 21, a certificate's 14 signatures are about 92–99 KB in full and 2–9 KB compact, and a close certificate about 91 KB, still fine for a light client (64 is the schema's ceiling; [Benchmark](#benchmark)) |
| `operatorCapBps` | 1,000 (10%) | the brief's cap: no operator can come near a third alone |
| `burnWindowEpochs` | 28 | four weeks of burns: recent enough to follow standing, long enough not to be bought in a day |
| `incomePerEpoch` | 10,000,000 (10 FAIRS) | a round daily income |
| `equilibriumEpochs` | 1,000 | k × income = 10,000 FAIRS, Atlas's equilibrium (100 weeks × 100); about 30% decay a year |
| `freeEntriesPerEpoch` | 16 | a person's day of burns, ballots and proposals with room to spare |
| `entryFee` | 100,000 (0.1 FAIRS) | a day's income buys 100 more entries: nothing for a person, real for a flood |
| `minBurn` | 1 | any amount gives reach; the fee already prices the entry |
| `transfers` | false | spend-only FairShares until the legal questions are cleared |
| `votingEpochs` | 14 | two weeks to hear about a proposal and vote |
| `activationDelayEpochs` | 7 | a week for nodes to prepare (an upgrade to install) |
| `turnoutBps` | 500 (5%) | low enough to pass anything in an early, small electorate, high enough to stop a handful |
| `supermajorityBps` | 6,667 | two thirds for upgrades and handover, which change the rules of change |
| `jailEpochs` | 28 | a four-week ban, as long as the burn window |
| `scoreMax` / `scoreExact` / `scoreMissingCap` / `scoreAbsent` / `scoreWrong` | 1,000 / 10 / 10 / 20 / 1,000 | a provably wrong reveal costs everything; missing data a little; absence twice an honest day's gain |
| `batchMaxMs` / `batchMaxVotes` | 500 ms / 4,096 | under a second to certify; one signature per 4,096 votes |
| `commitMs` / `revealMs` | 60 s / 60 s | time to signal certificates and gather commits and reveals |
| `proposeMs` / `prevoteMs` / `precommitMs` / `roundStepMs` | 30 s / 10 s / 10 s / 5 s | the inputs are large; later rounds wait longer |
| `clockToleranceMs` | 60 s | how early before the epoch's end a reveal may be dated: clocks differ, but no one closes an epoch early |

## Formal model

[spec/certify.qnt](spec/certify.qnt) models certification and the close's computation: two accounts, a fixed tree of
entries an owner can sign (siblings are equivocation), five witnesses whose set and weights change every epoch, one of
them Byzantine (it votes for anything, hides votes, claims certificates, and forges entries of the log account, `b`:
bodies it serves and votes for, under a checkpoint the account's pinned key never signed), lodging and the lodging
window, freezing,
blocking, and a close that may pick any set of reveals worth a quorum. The leaf lists one pending entry
(`PENDING_KEPT` = 1, where the code keeps 8), so every equivocation holds more entries than it lists, and a late
certificate for an unlisted one must still resolve it. Invariants: `noConflictingCertificates`,
`noConflictingCertificatesInWindow`, `noCertificateContradicted` (P1a), `nothingLost`, `oneHistory` (P4),
`conservation` and `noAlarm` (P3; `noAlarm` includes a resolved entry the reserve does not cover), `noForgedApplied`
(P1c: no forged entry is ever applied, or held by a close), together `safety`. The close takes a log account's body only
if its checkpoint verifies under the pinned key (`authentic`), which an owner's entries do and a forgery never does.
Registration and rotation are not modeled: `b`'s key is pinned throughout.

[spec/close.qnt](spec/close.qnt) models the agreement: four weighted witnesses, one Byzantine, commit and reveal, and
Tendermint's rounds with locks over three candidate values, in any message order. A tally counts each witness once per
value, so a witness's prevotes (or precommits) for two values in one round count toward both
([Counting and gossip](#agreeing-on-the-close)). Every message goes into one pool that every witness reads as soon as it
is sent. That covers every delivery gossip can produce, relay and resending included: each honest rule only asks that
enough messages exist, and a timeout or a move to the next round may come at any step, so a witness that has received
fewer messages can do nothing the model's witness cannot. Two rules that restrict honest witnesses are left out, which
only adds behaviour: validity (every value is valid to every witness), and that a witness takes only the first proposal
of a round it receives. The model is one close over one set whose faulty weight is below a third, the assumption P1
makes. How the next set is chosen (scores, then convictions, jailing, and the carried set that drops jailed witnesses,
[Weights](#weights)) is not modeled, here or in `certify.qnt`, whose sets follow a fixed schedule; a unit test
([core.test.ts](src/core.test.ts)) carries a set past a jailed witness, and the simulation's `byzantine-third` runs
convict and drop colluders. Invariants: `oneClose` (P1b), `agreement`, `commitBeforeReveal`, together `safety`.

The Byzantine witness of `close.qnt` equivocates as hard as it can: in one step it sends, for a round, every proposal,
or a prevote or a precommit for every value. Every honest rule only asks whether enough messages exist, so this
adversary can do anything a quieter one can, and random runs reach the dangerous interleavings far sooner. `initAgreeing`
starts the same model after every honest witness has committed and revealed, so runs spend their steps on the rounds.

Both declare observations (`appliedChain`, `pendingResolved`, `lateLodged`, `equivocationHeld`, `certifiedEquivocator`,
`unlistedResolved`, `forgeryAtHead`, the last a forgery building on its account's agreed head voted for at a close,
which one revealed vote would hold if the close took its body; `someDecision`, `lateDecision`, `splitLocks`,
`equivocationCounted`, the last a quorum reached only by counting a witness that signed for two values in its round)
that a run must reach, so the invariants are not true for want of trying. Run with Quint 0.35.0 (`npm i
@informalsystems/quint`), its rust simulator, and Apalache 0.62.4 (which `quint verify` fetches), from this directory,
on 2026-12-05:

```sh
quint run spec/certify.qnt --invariant safety --max-samples 2500000 --max-steps 40 --backend rust
quint run spec/close.qnt --invariant safety --max-samples 1600000 --max-steps 40 --backend rust
quint run spec/close.qnt --init initAgreeing --invariant safety --max-samples 1600000 --max-steps 40 --backend rust
quint run spec/certify.qnt --observation pendingResolved --max-samples 200000 --max-steps 40 --backend rust  # and each other observation
quint run spec/close.qnt --observation equivocationCounted --max-samples 200000 --max-steps 40 --backend rust  # and each other observation
quint verify spec/certify.qnt --invariant safety --max-steps 3
quint verify spec/close.qnt --invariant safety --max-steps 10
quint verify spec/close.qnt --init initAgreeing --invariant safety --max-steps 8
```

| Run | Result |
| --- | --- |
| `certify`, 2,500,000 runs of 40 steps | no violation (737 s, 3,392 runs/s; seed `0x4aee5bcbbf337e24`) |
| `close` from `init`, 1,600,000 × 40 | no violation (1,089 s, 1,470 runs/s, beside the next run on a shared machine; seed `0xf3ef0ad0046ada25`) |
| `close` from `initAgreeing`, 1,600,000 × 40 | no violation (1,164 s, 1,375 runs/s; seed `0xec746946a39a69e9`) |
| Observations | all eleven reached; `certify`'s seven each in under 4 s, in 7 (`forgeryAtHead`) to 14,782 (`unlistedResolved`) runs; `close`'s four in 11 (`equivocationCounted`) to 8,705 (`splitLocks`) runs |
| `verify certify`, 3 steps | no violation (739 s) |
| `verify close`, 6 and 10 steps | no violation (13 s, 783 s) |
| `verify close` from `initAgreeing`, 8 steps | no violation (351 s) |
| Deeper bounds (`certify` 5 steps, `close` 14) | did not finish within 30 and 40 minutes on this machine |

The `certify` rows are from the current model, rerun after the forging witness and `noForgedApplied` were added (the
deeper bound was tried on the model before them, which had fewer moves). The `close` rows are from the current model
too, rerun after `close.qnt` was checked against [Counting and gossip](#agreeing-on-the-close). That check changed none
of its rules (it already counted each witness once per value, and its one message pool covers relay), only its comments
and the `equivocationCounted` observation, so the deeper `close` bound still stands. To show the invariants can fail,
each rule was removed in turn from a copy of the model and simulated again (300,000 × 60 for `certify`, before
`PENDING_KEPT`; up to 2,000,000 × 40 for the current `close`, stopping at the first violation):

| Rule removed | Caught by |
| --- | --- |
| a witness votes once per height of an account per epoch | `noCertificateContradicted`, `nothingLost` (90 s) |
| a vote's debit must be covered | `noAlarm`: a negative balance (330 s) |
| an account with a pending entry takes only that entry | `nothingLost` (310 s) |
| any one revealed vote holds an entry (mutated: votes worth 3 of 7) | `nothingLost` (16 s) |
| the close takes reveals worth a quorum (mutated: worth 3 of 7) | `nothingLost` (24 s) |
| a late certificate is lodged only within its window | not caught: the vote rule and the close already ignore one outside the window, so this check is a second line |
| Tendermint's lock (a locked witness prevotes only its value) | `oneClose` from `initAgreeing` (815 s, about 1,950,000 runs in; seed `0xe1f3f737a47f54a8`); not from `init` within 2,000,000 runs (899 s) |
| faulty weight below a third (mutated: 3 of 7) | `oneClose` from `init` (783 s) and `initAgreeing` (249 s) |
| the close takes a log account's body only under its pinned checkpoint key (mutated: by inclusion alone, `authentic` = `served`; 40 steps) | `noForgedApplied`, in the first run (under 0.1 s); with `noForgedApplied` left out of `safety`, no other invariant caught it in 300,000 runs (84 s): a forgery held or applied breaks no balance or chain rule, only authorship |

## Simulation

[src/simulation](src/simulation) runs this package's functions as witnesses and owners in a simulated world: one seeded
PRNG, a simulated clock and event queue, and a network that delays, reorders, drops and partitions messages
([world.ts](src/simulation/world.ts)). Everything comes from the seed, so a failing seed replays exactly:
`runScenario(seed, options)`. A witness is witness-node, closing and agreement driven by messages and timers
([witness-host.ts](src/simulation/witness-host.ts)). Signatures are a stand-in with hsig/1's shapes (one SHA-256): the
properties do not depend on the scheme, and the [Benchmark](#benchmark) measures the real one. Timeouts are shortened
(`SIM_PARAMS`: commit 2 s, reveal 1 s, propose 1.5 s, batches of 64 votes or 20 ms) and an epoch lasts an hour.

Each seed draws:

- 7 or 10 witnesses of equal weight (a genesis names at least 7), and 3 to 5 owners writing transfers and burns, one
  position in flight each, beside a log author (`author-0.sim`, funded at genesis with its checkpoint key pinned) that
  writes transfers and burns from its log and, from epoch 1, rotates its checkpoint key once at an entry drawn, the
  entries after it shown under the new key, often in the same epoch;
- 0 to f Byzantine witnesses (f = 2 of 7, 3 of 10: below a third of the weight), each with its own mix of misbehaviour
  ([byzantine.ts](src/simulation/byzantine.ts)): voting for anything it is asked (with a double-spending owner, that is
  collusion), equivocating in the agreement (a different proposal, prevote or precommit to different witnesses),
  withholding its commit and reveal, revealing a state root its inputs do not give, leaving its last batch out of its
  reveal, forging log accounts' entries (each epoch, for up to three of the run's log accounts, drawn from the author,
  the verifier or the governed runs' verifiers and registries, and the witnesses: a registration of a key of its own, a
  transfer above it and a transfer beside it, each in the account's log shape under a checkpoint it signed, which it
  votes for, sends to the other witnesses and reveals);
- in half the seeds, an owner that double-spends: racing two entries at one height to every witness, or splitting them
  so each half of the honest witnesses sees one while the Byzantine witnesses see both;
- the network before GST (20% to 160% of an epoch): up to 25% of messages dropped, delays up to half a second with
  spikes up to 15 s that reorder, up to two partitions and two crashes of up to two minutes, half of them within 30 s
  of an epoch boundary, so entries are in flight when an epoch ends; clocks skewed by up to a second; one seed in ten
  calm throughout.

The **governed** runs ([governance.ts](src/simulation/governance.ts)) add, beside every fault above, owners that write
the rest of the records. Their genesis names two founders and lists no verifier or era, and `votingEpochs` is 1 and
`activationDelayEpochs` 2, so laws pass and take effect within a run of four closes, or six in three seeds in ten (the
long runs). Each draws:

- the founders' laws: one founder lists two verifiers and an era in epoch 0 (in force from epoch 2), in half the seeds
  raises `incomePerEpoch`, funds the registries, and in most seeds writes a handover in epoch 1 (in force from epoch 3);
  after it, that founder pays the fee and a free entry of its is refused. The other founder writes a parameter law in
  epoch 2, passed as it is applied, and another in epoch 3, a proposal once the handover is in force (by then it counts as
  a person);
- the verifiers, log accounts with no checkpoint key at genesis, registering their keys in epoch 2 (free once listed)
  before they attest, and one of them rotating its key in epoch 3 before its resolutions;
- 3 to 5 persons the verifiers attest in epoch 2, and in three seeds in four one or two of them attested again, by the
  other verifier, to another key, under the same tag and with the same assurance: contested. In epoch 3 the contest is
  left, or resolved by a stronger re-attestation of either holder or by revoking the duplicate; the contested holders'
  laws are refused;
- a person's law in epoch 3: a parameter, removing a verifier, or in the long runs that the founder does not hand over, a
  handover, which needs the supermajority. In the long runs every person votes in epoch 4, some changing their ballot,
  and some runs let an attestation lapse, revoke one at its holder's request, or withdraw a registration;
- 1 to 3 registries whose operators a verifier attests in `operator`, funded in epoch 1, registering their checkpoint
  keys in epoch 2 and offering to witness in epoch 3 with their operator's signed consent.

A run lasts until every honest witness has decided close 2 (three closes; a governed run four or six), and the observer
([observer.ts](src/simulation/observer.ts)) checks:

| Check | Property |
| --- | --- |
| No two conflicting entries get votes worth a quorum in one epoch or in adjacent ones, and no entry that did is contradicted by the agreed chain within its window | P1a |
| No two values of one close get precommits worth a quorum, and every honest witness decides the same value | P1b |
| Every honest witness's computed state has the decided value's root, and all compute the same root; one honest witness, drawn per seed, checks every reveal and computes every close on its own instead of sharing the work | P2 |
| No close raises an alarm (two certified children, a negative balance), and balances and reserves, summed by the observer, are non-negative and sum to the supply, issued − decayed − destroyed | P3 |
| Every applied entry extends its account's history at the next height, none twice, and every account's head is its last applied entry | P4 |
| Every certificate an owner assembled in epoch e is applied by close e + 1, a log account's registration excepted ([Checkpoint keys](#checkpoint-keys)) | nothing lost at the boundary |
| No entry a Byzantine witness forged for a log account is applied or left pending by any close, and no honest witness votes for one | P1c |
| No honest witness is convicted, and every close is decided | accountability; liveness after GST |
| After every close, against an account the observer works out from the records the close applied and this README alone, never with the ledger's functions ([shadow.ts](src/simulation/shadow.ts)): every applied entry was valid where it stood (its type's rule, fee and cover), or a no-op where it was not; the close issued the income of each person counting at e under the rules in force during e, and destroyed exactly the valid entries' fees and burns; every account it left alone only decayed, plus the income if it counts; every `checkpoint-key` leaf holds the key the applied registrations and rotations make it | Account chains, FairShares, Checkpoint keys |
| Every tag leaf holds the attestations made and counts for the holder they make; a contested tag counts for neither holder: no account lists it, neither draws income from it, the supply's `persons` counts neither | Personhood |
| The `rules` leaf is what the laws passed make it, each law entering it at the close of `activates − 1` and not before; every proposal's tally, electorate and status, and every candidate a registration made, are as the records say | Governance, Candidacy |
| Once a handover is in force, `founders` is empty, a founder's law opens a vote instead of passing as it is applied, and a founder that does not count otherwise pays the fee | P7 |

The **outage** runs also take down a third or more of the weight (3 of 7, 4 of 10) from just before the first boundary
for 1 to 10 minutes: nothing may be decided or certified while it is down (past the messages already in flight), nothing
forks, and every close is decided once it is back (P8).

| Suite | Seeds | Result | Time |
| --- | --- | --- | ---: |
| `random-1` … `random-6` | 3,000 (1 to 3,000) | every check holds | 1,019 s |
| `outage` | 400 (100,001 to 100,400) | every check holds, P8 included | 134 s |
| `byzantine-third` | 40 (200,001 to 200,040) | the broken assumption caught every time (below) | 11 s |
| `governance-1` … `governance-5` | 1,000 (300,001 to 301,000) | every check holds | 1,049 s |
| P3 over random histories ([conservation.test.ts](src/conservation.test.ts)) | 150 histories of four closes | holds | 22 s |

These are the full sweeps (`LEDGER_SIM_SEEDS=1`, [Commands](#commands)); a plain `test`, and so CI, runs a tenth of
each suite's seeds. Each seed is a test of its own, so a failure names its seed and the runner reports every second or
two; the governed suites also check, per ten seeds, that their runs reached contested tags, laws in effect, a handover
and registrations. The whole package suite with the full sweeps took 37 minutes on the benchmark machine, on one worker and beside other work (unit tests 25 s;
the random, outage and `byzantine-third` sweeps 1,164 s; the governed sweeps 1,049 s, in chunks of 20 seeds then, the
slowest 33 s): a governed seed costs about four of the others, with more closes, owners and entries. Before checkpoint
keys the two sweeps took 876 s and 903 s; every seed now also runs a log author, witnesses that forge log entries in
half of them, and a check of each checkpoint under the pinned key.

That the runs reach what they claim to test, over seeds 1 to 300 (900 closes, 5,565 certificates): a close left an
account entries pending 365 times and blocked one 129 times, a later close applied a held entry 236 times, a Byzantine
witness was convicted 378 times (one witness at one close), 111 closes were decided after round 0, and the next set
changed at 163 closes. Byzantine witnesses forged 4,860 log entries, in 147 seeds, and the closes applied or held none;
the author's checkpoint key moved by a rotation in 213 seeds. Certified no-ops need a lying supermajority, so the P3
histories reach them and these runs do not.

Over governed seeds 300,001 to 300,300 (108 long runs, 1,416 closes, 17,282 certificates), the closes applied 2,567
attestations. A tag stood contested after 428 closes, in 232 seeds; a contest was resolved 222 times, in 187; and the
observer found a contested holder drawing no income 856 times. 106 attestations were revoked. 1,213 checkpoint keys
were registered (both verifiers and every registry, in every seed) and 300 rotated (one in every seed). Registrations
made 613 candidates, in every seed, and 44 withdrew. 1,349 founder laws passed as they were applied and 519 proposals
opened; 816 ballots were cast in 108 seeds and 152 laws passed by vote, in 106. 1,473 laws took effect, a handover
among them in 270 seeds, after which 219 founder laws opened a vote and a founder paid the fee 274 times. Honest
witnesses refused an entry the rules have them refuse 815 times (a contested holder's law, a founder's free entry after
the handover). Byzantine witnesses forged 7,704 log entries, in 140 seeds, and the closes applied or held none.

**With a third or more of the weight Byzantine** (`byzantine-third`), 3 of 7 witnesses vote for anything and an owner
splits a double spend so each half of the honest witnesses sees one entry. In every seed both entries are certified and
the observer flags P1a, as it must once the assumption is broken. The two certificates are `double-vote` evidence
against exactly the three colluders (the witnesses that signed both, `Observer.conflicts`), the close that sees both
convicts and jails them (step 3), and the set two epochs on holds only the four honest witnesses.

**P3 over random histories:** owners sign anything (overspends, short fees, double spends, burns, transfers to accounts
that do not exist yet); witnesses run the real `judge`, or vote for anything when Byzantine (15% of the witnesses in
most histories, 75% in three in ten); requests and certificates are lost; each close lists any five of the seven
reveals, or all of them. Every close conserves the supply, keeps every balance and reserve non-negative, raises no
alarm, and gives the same root whatever order it lists the reveals in. The histories apply entries, hold reserves,
issue income to attested persons and, where a supermajority lies, apply certified entries as no-ops.

## Benchmark

[bench/certificates.ts](bench/certificates.ts) measures certificates with the real hsig/1 suite
(`@intentic/sandbox-contract`: Ed25519 and ML-DSA-87, both verified), for 7, 21 and 64 witnesses of equal weight with
the fewest signers worth a quorum (5, 14, 43) and batches of 1, 100 and 1,000 votes: a witness signing one batch (the
tree, every vote's proof in one pass, one signature); a verifier checking one certificate alone (one hsig/1
verification per signer) and every certificate of a batch with a verifier that remembers the headers it verified
(`cachingVerifier`); and a certificate's bytes in full, compact (batches named by hash), and compact with the signed
headers shared across the batch.

Intel Core Ultra 9 275HX (16 threads), 22 GiB, Linux under WSL2, Bun 1.4.3, 2026-12-05. Single-threaded, with about 6
of the 16 cores busy with other work throughout. Medians of up to 15 runs; the batch columns are one run each.

| Batch | Sign one batch (ms) | Per entry (ms) |
| ---: | ---: | ---: |
| 1 | 8.00 | 7.997 |
| 100 | 14.74 | 0.147 |
| 1,000 | 35.20 | 0.035 |

| Witnesses | Signers | Batch | Verify one certificate (ms) | Verify the batch's certificates (ms) | Per entry (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 7 | 5 | 1 | 19.2 | 18 | 18.02 |
| 7 | 5 | 100 | 25.2 | 38 | 0.38 |
| 7 | 5 | 1,000 | 19.0 | 200 | 0.20 |
| 21 | 14 | 1 | 49.3 | 51 | 51.14 |
| 21 | 14 | 100 | 62.6 | 89 | 0.89 |
| 21 | 14 | 1,000 | 46.5 | 563 | 0.56 |
| 64 | 43 | 1 | 144.1 | 140 | 140.03 |
| 64 | 43 | 100 | 138.8 | 249 | 2.49 |
| 64 | 43 | 1,000 | 149.3 | 1643 | 1.64 |

| Witnesses | Signers | Batch | Certificate (bytes) | Compact (bytes) | Compact + headers per entry (bytes) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 7 | 5 | 1 | 33,065 | 915 | 33,450 |
| 7 | 5 | 100 | 34,715 | 2,555 | 2,880 |
| 7 | 5 | 1,000 | 35,425 | 3,260 | 3,293 |
| 21 | 14 | 1 | 92,068 | 2,044 | 93,146 |
| 21 | 14 | 100 | 96,688 | 6,636 | 7,547 |
| 21 | 14 | 1,000 | 98,676 | 8,610 | 8,701 |
| 64 | 43 | 1 | 282,221 | 5,698 | 285,532 |
| 64 | 43 | 100 | 296,411 | 19,802 | 22,601 |
| 64 | 43 | 1,000 | 302,517 | 25,865 | 26,145 |

One hsig/1 signature costs about 8 ms to make and 3.4 to 3.8 ms to verify, and those dominate everything else. Batching
is what makes certification cheap: a witness signs 1,000 votes in 35 ms (0.035 ms each), and a node checking a batch's
certificates pays the signatures once per batch, 0.2 ms an entry with 7 witnesses and 0.56 ms with 21, against 18 and
51 ms one at a time. A certificate on its own is about 33 KB with 7 witnesses, 92 to 99 KB with 21 and 280 to 300 KB
with 64, nearly all signatures and headers; in compact form, with the headers exchanged once per batch, it is 3.3 KB an
entry with 7 witnesses and 8.7 KB with 21 at batches of 1,000.

## Rejected alternatives

- **Model A as drawn** (every node computes the day's balance sheet; the sheet most nodes agree on wins): nodes' views
  differ honestly, so no sheet need win; counting nodes is open to Sybils; and nothing is final until the day ends.
- **A BFT blockchain** (one total order of every entry): a single pipeline bottlenecks throughput and latency, and a
  payment needs no total order; one BFT agreement a day on a state root is all the ordering the ledger needs.

## Out of scope

- **Shared state** (an order book, a contract several parties write) needs a total order over those parties' entries:
  it would get its own consensus lane later, not this one.
- **Secret ballots and delegation**, and `TrustAllocation` weighting anything on the ledger: later, by upgrade.

## Open questions

- **Legal.** Before anything here carries value, a lawyer must clear: who is the GDPR controller of attestations and of
  a ledger that cannot erase; whether transferable FairShares are a crypto-asset under MiCA (which is why transfers are
  off); and whether hosted sandboxes holding personhood keys or witness keys would be custody.
- **Personhood keys without a sandbox:** which client holds them, and how a lost key is replaced (revocation with
  `key-lost`, then a new attestation of the same tag).
- **Recovery after a permanent halt:** a recovery genesis naming the last close certificate and copying its state.
- **A lost or stolen checkpoint key:** only the key in force rotates a log account's key
  ([Checkpoint keys](#checkpoint-keys)), so a lost one leaves the account unable to write and a stolen one lets the
  thief write and rotate it away. A recovery key (say, the author's hsig-root/1 root key, which today signs nothing on
  the ledger) would have to be in the `checkpoint-key` leaf too, so the close can check a recovery rotation as
  deterministically as a rotation.
- **Cost of scoring:** recomputing each listed reveal's own state root is up to 21 extra computations a close; a root of
  certified entry ids alone may be enough.
- **Eager decay** touches every account every close; a lazy form (`asOf` epochs, computed on use) would change the leaf.
- **Light-client sync** walks a close certificate per epoch; skipping needs sets that sign their successors.
- **Log accounts after intentic-network/3:** when the ledger resumes, its log accounts move from host-addressed strict
  logs to envelope key chains (an author id and its key log, per [network-protocol](../network-protocol/README.md)).

## Key files

- [src/records.ts](src/records.ts): the consensus-tier record profiles.
- [src/witness.ts](src/witness.ts): votes, batches, certificates, the certify and lodge doors.
- [src/close.ts](src/close.ts): commits, reveals, close values, Tendermint messages, close certificates, evidence.
- [src/state.ts](src/state.ts): the state leaves, the sparse Merkle tree and its proofs.
- [src/amounts.ts](src/amounts.ts): quorum, fees, decay and issuance, weights under the cap.
- [src/chain.ts](src/chain.ts): reading an entry on its own, the checkpoint key in force for it, and judging it at its
  place.
- [src/witness-node.ts](src/witness-node.ts): an honest witness during an epoch: judge, vote, batch, lodge, freeze.
- [src/listing.ts](src/listing.ts), [src/compute.ts](src/compute.ts), [src/effects.ts](src/effects.ts),
  [src/laws.ts](src/laws.ts), [src/weights.ts](src/weights.ts): which reveals can be listed, and the close computation
  (steps 2–10, records' effects, laws, scoring and the next set).
- [src/closing.ts](src/closing.ts), [src/agreement.ts](src/agreement.ts): a witness at the close (commit, reveal,
  judging values) and the weighted Tendermint state machine.
- [src/evidence.ts](src/evidence.ts), [src/light.ts](src/light.ts): checking evidence; a light client following closes
  and checking proofs.
- [src/simulation](src/simulation): the deterministic simulation ([Simulation](#simulation)).
- [src/safety.test.ts](src/safety.test.ts): one regression per finding of the safety review (each fails on the code
  before its fix).
- [bench/certificates.ts](bench/certificates.ts): the hsig/1 benchmark ([Benchmark](#benchmark)).
- [scripts/vectors.ts](scripts/vectors.ts): writes the golden vectors in [vectors](vectors), deterministically;
  [src/vectors.test.ts](src/vectors.test.ts) reads them back.
- [spec/certify.qnt](spec/certify.qnt), [spec/close.qnt](spec/close.qnt): the Quint model.

## Commands

```sh
pnpm --filter @intentic/network-ledger test        # unit tests, then a tenth of every sweep's seeds (a few minutes; what CI runs)
LEDGER_SIM_SEEDS=1 pnpm --filter @intentic/network-ledger test   # the full sweeps, every seed below (about 40 minutes)
pnpm --filter @intentic/network-ledger typecheck   # source, tests, simulation, benchmark and vector generator
pnpm --filter @intentic/network-ledger bench       # the hsig/1 benchmark
pnpm --filter @intentic/network-ledger vectors     # rewrite vectors/*.json (the same bytes on unchanged sources)
```
