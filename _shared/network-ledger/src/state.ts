import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, concatBytes, fromHex, sameBytes, toHex, utf8 } from "@intentic/network-protocol";
import { z } from "zod";
import type {
    AccountSchema} from "./codec.js";
import {
    BigTotalSchema,
    CountSchema,
    EpochSchema,
    Hex32Schema,
    HsigPublicKeySchema,
    LogAccountSchema,
    PersonhoodAccountSchema,
} from "./codec.js";
import { CloseCertificateSchema } from "./close.js";
import { AssuranceSchema, CoreSchema, EraSchema, NamespaceSchema, ParamsSchema, VerifierSchema,ChangesSchemas,LEGISLATION_TYPES } from "./params.js";

/* THE AGREED STATE: what a close leaves, as leaves of one SHA-256 sparse Merkle tree whose root the close value names
   (P5). Every leaf sits at SHA-256 of its key's UTF-8 bytes; its value is a strict JSON shape, hashed as canonical JSON.
     leaf node   SHA-256(0x00 ‖ key hash ‖ SHA-256(canonical value))
     inner node  SHA-256(0x01 ‖ left ‖ right), but 32 zero bytes when both children are (the empty subtree)
   The tree is 256 levels deep: bit d of the key hash (most significant first) picks the side at depth d, 0 left. A
   proof lists the non-empty siblings from the root down, with a 256-bit map of which depths have one. */

const Amount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const EntryUri = z.string().max(2048).regex(/^inp:\/\//u);
const BurnWindow = z.array(z.strictObject({ epoch: EpochSchema, amount: BigTotalSchema })).max(3650);

// An account. Balance and held are uFAIRS; `pending` the entries the last close saw votes for but no certificate.
export const AccountLeafSchema = z.strictObject({
    kind: z.literal("account"),
    height: CountSchema,
    head: Hex32Schema.optional(),
    anchor: z.strictObject({ size: CountSchema, root: Hex32Schema }).optional().describe("A log account's: the checkpoint its head was certified at."),
    balance: Amount,
    held: Amount.describe("Reserved for pending entries: not spendable, not decayed."),
    pending: z.array(z.strictObject({ height: CountSchema, entry: Hex32Schema, debit: Amount })).max(8),
    blocked: z.boolean().describe("Pending entries disagree (the owner equivocated): no witness votes for the account this epoch."),
    persons: z.array(z.strictObject({ ns: NamespaceSchema, era: CountSchema, tag: Hex32Schema })).max(8).describe("The tags it counts by."),
    key: HsigPublicKeySchema.optional().describe("A personhood account's key, once an attestation or its first entry brought it."),
});
// The hsig/1 key a log account's checkpoints must be signed with at its agreed head (README, Checkpoint keys): put by its
// genesis allocation or its first AuthorizeAction, replaced by each later one. A log account without one has no entry
// certified but its registration.
export const CheckpointKeyLeafSchema = z.strictObject({
    kind: z.literal("checkpoint-key"),
    key: HsigPublicKeySchema,
    height: CountSchema.describe("The height of the AuthorizeAction that set it in the account's chain; 0 for genesis."),
});
export const BurnScoreLeafSchema = z.strictObject({
    kind: z.literal("burn-score"),
    subject: z.enum(["registry", "content"]),
    total: BigTotalSchema.describe("Every burn ever credited."),
    window: BurnWindow.describe("Each of the last burnWindowEpochs closed epochs' burns, oldest first, empty epochs left out."),
    score: BigTotalSchema.describe("The window's sum: what ranks it and weighs a witness."),
});
export const RankLeafSchema = z.strictObject({
    kind: z.literal("rank"),
    subject: z.enum(["registry", "content"]),
    top: z.array(z.strictObject({ id: z.string().max(2048), score: BigTotalSchema })).max(1024).describe("Highest score first, ties by id."),
});
export const TagLeafSchema = z.strictObject({
    kind: z.literal("tag"),
    holders: z
        .array(
            z.strictObject({
                account: PersonhoodAccountSchema,
                attestation: EntryUri,
                verifier: LogAccountSchema,
                assurance: AssuranceSchema,
                notBefore: EpochSchema,
                notAfter: EpochSchema,
            }),
        )
        .max(8),
    counting: PersonhoodAccountSchema.nullable().describe("The one holder the tag counts for, or null: none, or contested."),
});
export const CandidateLeafSchema = z.strictObject({
    kind: z.literal("candidate"),
    key: HsigPublicKeySchema,
    operator: PersonhoodAccountSchema,
    active: z.boolean(),
    score: CountSchema,
    jailedUntil: EpochSchema.optional(),
});
export const SetLeafSchema = z.strictObject({
    kind: z.literal("set"),
    members: z.array(z.strictObject({ witness: LogAccountSchema, weight: z.number().int().min(1), key: HsigPublicKeySchema })).min(1).max(64),
});
export const RulesLeafSchema = z.strictObject({
    kind: z.literal("rules"),
    params: ParamsSchema,
    verifiers: z.array(VerifierSchema).max(256),
    eras: z.array(EraSchema).max(64),
    core: CoreSchema,
    founders: z.array(PersonhoodAccountSchema).max(16).describe("Empty from the epoch a handover law takes effect."),
    upcoming: z
        .array(z.strictObject({ activatesEpoch: EpochSchema, law: Hex32Schema, legislationType: z.enum(LEGISLATION_TYPES), changes: z.union(Object.values(ChangesSchemas)) }))
        .max(64),
});
export const ProposalLeafSchema = z.strictObject({
    kind: z.literal("proposal"),
    proposer: PersonhoodAccountSchema,
    legislationType: z.enum(LEGISLATION_TYPES),
    changes: z.union(Object.values(ChangesSchemas)).describe("What the law changes: the close that passes it needs them, and the record is not in the state."),
    opens: EpochSchema,
    closes: EpochSchema,
    yes: CountSchema,
    no: CountSchema,
    abstain: CountSchema,
    electorate: CountSchema.describe("Counting persons after the close that applied it: what turnout is measured against."),
    status: z.enum(["open", "passed", "failed"]),
});
// Where an attestation's line is: a revocation names the attestation by entry, and the close finds its tag leaf here.
export const AttestationLeafSchema = z.strictObject({ kind: z.literal("attestation"), era: CountSchema, ns: NamespaceSchema, tag: Hex32Schema, holder: PersonhoodAccountSchema });
// A person's ballot on a proposal, keyed by the person (the `person` tag its account counted by), with the account that
// cast it: one person, one ballot, whichever of its keys it votes with.
export const BallotLeafSchema = z.strictObject({ kind: z.literal("ballot"), option: z.enum(["yes", "no", "abstain"]), epoch: EpochSchema, account: PersonhoodAccountSchema });
export const SupplyLeafSchema = z.strictObject({
    kind: z.literal("supply"),
    issued: BigTotalSchema,
    decayed: BigTotalSchema,
    destroyed: BigTotalSchema,
    supply: BigTotalSchema.describe("issued - decayed - destroyed: every balance and held reserve summed."),
    persons: CountSchema,
});
export const LeafSchema = z.discriminatedUnion("kind", [
    AccountLeafSchema,
    CheckpointKeyLeafSchema,
    BurnScoreLeafSchema,
    RankLeafSchema,
    TagLeafSchema,
    CandidateLeafSchema,
    SetLeafSchema,
    RulesLeafSchema,
    ProposalLeafSchema,
    BallotLeafSchema,
    SupplyLeafSchema,
    AttestationLeafSchema,
]);
export type Leaf = z.infer<typeof LeafSchema>;

// Where each leaf lives (README, State).
export const leafKeys = {
    account: (account: z.infer<typeof AccountSchema>) => `account:${account}`,
    checkpointKey: (account: z.infer<typeof LogAccountSchema>) => `checkpoint-key:${account}`,
    registry: (registry: string) => `burn:registry:${registry}`,
    content: (entryUri: string) => `burn:content:${entryUri}`,
    rank: (subject: "registry" | "content") => `rank:${subject}`,
    tag: (era: number, ns: string, tag: string) => `tag:${era}/${ns}/${tag}`,
    candidate: (witness: string) => `candidate:${witness}`,
    set: (epoch: number) => `set:${epoch}`,
    rules: () => "rules",
    proposal: (law: string) => `proposal:${law}`,
    // `voter` is `tag:<era>/person/<tag>`, the person tag the ballot's account counted by (ledger.ts voterOf).
    ballot: (law: string, voter: string) => `ballot:${law}/${voter}`,
    attestation: (entryUri: string) => `attestation:${entryUri}`,
    supply: () => "supply",
} as const;

const EMPTY: Uint8Array = new Uint8Array(32);
const LEAF = Uint8Array.of(0);
const NODE = Uint8Array.of(1);
export const DEPTH = 256;

export const keyHash = (key: string): Uint8Array => sha256(utf8(key));
export const leafNode = (key: string, value: Leaf): Uint8Array => sha256(concatBytes(LEAF, keyHash(key), sha256(canonicalBytes(value))));
const inner = (left: Uint8Array, right: Uint8Array): Uint8Array => (sameBytes(left, EMPTY) && sameBytes(right, EMPTY) ? EMPTY : sha256(concatBytes(NODE, left, right)));
const bitAt = (hash: Uint8Array, depth: number): number => ((hash[depth >> 3] ?? 0) >> (7 - (depth & 7))) & 1;

/* HOW THE ROOT IS COMPUTED FAST, without changing what it is. A subtree holding one leaf still costs a hash per level
   below it (256 in all), so a leaf's "lone path", the hash of the subtree at each depth that holds it alone, is kept by
   its leaf node: a leaf that did not change, or that another computation of the same close already placed, costs nothing
   below the depth where it parts from its neighbours. Leaf values are never mutated (every write puts a new object),
   so a value's hash is kept by the object. */
const valueHashes = new WeakMap<Leaf, Uint8Array>();
const keyHashes = new Map<string, Uint8Array>();
const KEY_HASHES_MAX = 1 << 16;
const cachedKeyHash = (key: string): Uint8Array => {
    let hash = keyHashes.get(key);
    if (hash === undefined) {
        if (keyHashes.size >= KEY_HASHES_MAX) {
            keyHashes.clear();
        }
        hash = keyHash(key);
        keyHashes.set(key, hash);
    }
    return hash;
};
const cachedLeafNode = (key: string, value: Leaf): Uint8Array => {
    let valueHash = valueHashes.get(value);
    if (valueHash === undefined) {
        valueHash = sha256(canonicalBytes(value));
        valueHashes.set(value, valueHash);
    }
    return sha256(concatBytes(LEAF, cachedKeyHash(key), valueHash));
};
const lonePaths = new Map<string, Uint8Array>();
const LONE_PATHS_MAX = 4096;
// The hash of the subtree at `depth` that holds only this leaf.
const lone = (placed: Placed, depth: number): Uint8Array => {
    const id = placed.nodeHex;
    let path = lonePaths.get(id);
    if (path === undefined) {
        path = new Uint8Array((DEPTH + 1) * 32);
        path.set(placed.node, DEPTH * 32);
        let hash = placed.node;
        for (let level = DEPTH - 1; level >= 0; level--) {
            hash = bitAt(placed.path, level) === 0 ? inner(hash, EMPTY) : inner(EMPTY, hash);
            path.set(hash, level * 32);
        }
        if (lonePaths.size >= LONE_PATHS_MAX) {
            const oldest = lonePaths.keys().next().value;
            if (oldest !== undefined) {
                lonePaths.delete(oldest);
            }
        }
        lonePaths.set(id, path);
    }
    return path.subarray(depth * 32, depth * 32 + 32);
};

type Placed = { readonly key: string; readonly path: Uint8Array; readonly pathHex: string; readonly node: Uint8Array; readonly nodeHex: string };
// Every leaf, ordered by its path: the leaves of any subtree are then one run of the list, 0-side first.
const place = (leaves: ReadonlyMap<string, Leaf>): Placed[] =>
    [...leaves]
        .map(([key, value]) => {
            const path = cachedKeyHash(key);
            const node = cachedLeafNode(key, value);
            return { key, path, pathHex: toHex(path), node, nodeHex: toHex(node) };
        })
        .toSorted((a, b) => (a.pathHex < b.pathHex ? -1 : a.pathHex > b.pathHex ? 1 : 0));
// The first index in [lo, hi) whose path has a 1 at `depth` (the run's paths agree above it, so 0s come first).
const splitAt = (items: readonly Placed[], lo: number, hi: number, depth: number): number => {
    let low = lo;
    let high = hi;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (bitAt(items[mid]?.path ?? EMPTY, depth) === 0) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
};
// The hash of the subtree at `depth` holding items[lo, hi).
const subtree = (items: readonly Placed[], lo: number, hi: number, depth: number): Uint8Array => {
    if (lo >= hi) {
        return EMPTY;
    }
    const only = items[lo];
    if (hi - lo === 1 && only !== undefined) {
        return lone(only, depth);
    }
    if (depth === DEPTH) {
        return only?.node ?? EMPTY;
    }
    const split = splitAt(items, lo, hi, depth);
    return inner(subtree(items, lo, split, depth + 1), subtree(items, split, hi, depth + 1));
};

// The root over a whole map of leaves.
export const stateRoot = (leaves: ReadonlyMap<string, Leaf>): string => {
    const items = place(leaves);
    return toHex(subtree(items, 0, items.length, 0));
};

export const StateProofSchema = z.strictObject({
    key: z.string().min(1).max(2200),
    value: LeafSchema.nullable().describe("The leaf, or null to prove there is none."),
    bitmap: Hex32Schema.describe("Bit d (most significant first) set when the sibling at depth d is not empty."),
    siblings: z.array(Hex32Schema).max(DEPTH).describe("The non-empty siblings, from the root down."),
});
export type StateProof = z.infer<typeof StateProofSchema>;

// A proof for `key` from a whole map of leaves (the counterpart of stateRoot).
export const proveState = (leaves: ReadonlyMap<string, Leaf>, key: string): StateProof => {
    const path = keyHash(key);
    const bitmap = new Uint8Array(32);
    const siblings: string[] = [];
    const items = place(leaves);
    let lo = 0;
    let hi = items.length;
    for (let depth = 0; depth < DEPTH && hi - lo > 0; depth++) {
        const only = items[lo];
        // Below a run of one leaf (this key's, or another's that proves absence) every sibling is empty.
        if (hi - lo === 1 && only !== undefined && only.key === key) {
            break;
        }
        const split = splitAt(items, lo, hi, depth);
        const [sameLo, sameHi, otherLo, otherHi] = bitAt(path, depth) === 0 ? [lo, split, split, hi] : [split, hi, lo, split];
        const sibling = subtree(items, otherLo, otherHi, depth + 1);
        if (!sameBytes(sibling, EMPTY)) {
            bitmap[depth >> 3] = (bitmap[depth >> 3] ?? 0) | (1 << (7 - (depth & 7)));
            siblings.push(toHex(sibling));
        }
        lo = sameLo;
        hi = sameHi;
    }
    return { key, value: leaves.get(key) ?? null, bitmap: toHex(bitmap), siblings };
};
// Whether a proof shows its key holds its value (or nothing) under `root`.
export const verifyState = (proof: StateProof, root: string): boolean => {
    const path = keyHash(proof.key);
    const bitmap = fromHex(proof.bitmap) ?? EMPTY;
    const present = Array.from({ length: DEPTH }, (_, depth) => bitAt(bitmap, depth) === 1);
    if (present.filter(Boolean).length !== proof.siblings.length) {
        return false;
    }
    let hash = proof.value === null ? EMPTY : leafNode(proof.key, proof.value);
    let next = proof.siblings.length - 1;
    for (let depth = DEPTH - 1; depth >= 0; depth--) {
        let sibling = EMPTY;
        if (present[depth] === true) {
            sibling = fromHex(proof.siblings[next] ?? "") ?? EMPTY;
            next -= 1;
        }
        hash = bitAt(path, depth) === 0 ? inner(hash, sibling) : inner(sibling, hash);
    }
    return toHex(hash) === root;
};

// What a light client is handed: a close certificate (checked against the epoch's set, itself proven from an earlier
// close's `set:<epoch>` leaf), and proofs of leaves under its state root.
export const LightProofSchema = z.strictObject({ close: CloseCertificateSchema, proofs: z.array(StateProofSchema).min(1).max(64) });
