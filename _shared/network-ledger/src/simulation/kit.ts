import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import {
    canonicalBytes,
    checkpointBody,
    type Checkpoint,
    type CheckpointVerifier,
    consistencyProof,
    entryLeaf,
    type Entry,
    inclusionProof,
    originOf,
    parseCheckpointBody,
    rootOf,
    SCHEMA_ORG,
    targetRkey,
    toBase64,
    toHex,
    utf8,
    concatBytes,
    CONSENSUS_TIER,
} from "@intentic/network-protocol";
import { HSIG_PUBLIC_BYTES, HSIG_SIG_BYTES, type HsigPublicKey, type HsigSig, ledgerIdOf, niOf, personhoodAccountOf, toBase64Url } from "../codec.js";
import type { EntryVerifiers } from "../chain.js";
import { type KeyChainEntry, keyChainEntryId, type EntryProof } from "../entries.js";
import { DEFAULT_PARAMS, type Genesis, type Params } from "../params.js";
import type { ConsensusRecord } from "../records.js";
import {
    checkpointMessage,
    EXTENSION_SUITE_DOMAIN,
    type HsigVerifier,
    KEY_CHAIN_DOMAIN,
    witnessMessage,
    type WitnessSigner,
} from "../signing.js";

/* A STAND-IN FOR THE HOST, so the simulation and the tests run thousands of ledgers a minute: keys of the real length
   whose signatures are SHA-256 tags (a real hsig/1 signature costs milliseconds; the benchmark measures those), a
   checkpoint signer for log authors (a key per author, rotated by name), a seeded random source, and builders for a
   genesis document and for entries. The ledger code cannot tell these from the host's: it only ever calls the verifier
   it is handed. */

// mulberry32: small, fast and seeded; every run of the same seed draws the same numbers.
export class Random {
    private state: number;
    public constructor(seed: number) {
        this.state = seed >>> 0;
    }
    public next(): number {
        this.state = (this.state + 0x6d2b79f5) >>> 0;
        let t = this.state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    }
    public int(below: number): number {
        return Math.floor(this.next() * below);
    }
    public chance(p: number): boolean {
        return this.next() < p;
    }
    public pick<T>(items: readonly T[]): T {
        const item = items[this.int(items.length)];
        if (item === undefined) {
            throw new Error("pick from nothing");
        }
        return item;
    }
    public between(low: number, high: number): number {
        return low + this.next() * (high - low);
    }
}

// Keys of hsig/1's length, derived from a name; the "secret" is the name's hash.
export interface SimKey {
    readonly name: string;
    readonly secret: string;
    readonly key: HsigPublicKey;
}

const expand = (seed: Uint8Array, length: number): Uint8Array => {
    const out = new Uint8Array(length);
    for (let at = 0, block = 0; at < length; block++, at += 32) {
        out.set(sha256(concatBytes(seed, Uint8Array.of(block & 255, block >> 8))).subarray(0, Math.min(32, length - at)), at);
    }
    return out;
};

const SignatureForm = z.object({ hsig: z.string() });

export class SimCrypto {
    private readonly secrets = new Map<string, string>();
    // Every checkpoint key each author address has had: what a host following its identity's rotations accepts.
    private readonly checkpointKeys = new Map<string, Map<string, SimKey>>();
    // Each full-length signature by its tag: a checkpoint is signed once and checked by every witness and every close.
    private readonly expanded = new Map<string, string>();

    public keyOf(name: string): SimKey {
        const secret = toHex(sha256(utf8(`sim key ${name}`)));
        const key = { hsig: toBase64Url(expand(utf8(secret), HSIG_PUBLIC_BYTES)) };
        this.secrets.set(key.hsig, secret);
        return { name, secret, key };
    }

    public sign(secret: string, domain: string, message: Uint8Array): HsigSig {
        return { hsig: toHex(sha256(concatBytes(utf8(`${secret}\n${domain}\n`), message))) };
    }

    // A signature a record carries (an operator's consent), which the record's schema holds to hsig/1's full length:
    // the same tag, expanded to 4,691 bytes.
    public signForRecord(secret: string, domain: string, message: Uint8Array): HsigSig {
        const tag = this.sign(secret, domain, message).hsig;
        const known = this.expanded.get(tag) ?? toBase64Url(expand(utf8(tag), HSIG_SIG_BYTES));
        this.expanded.set(tag, known);
        return { hsig: known };
    }

    public readonly verify: HsigVerifier = (domain, message, key, sig) => this.verifySync(domain, message, key, sig);

    public verifySync(domain: string, message: Uint8Array, key: HsigPublicKey, sig: HsigSig): boolean {
        const secret = this.secrets.get(key.hsig);
        if (secret === undefined) {
            return false;
        }
        const tag = this.sign(secret, domain, message);
        return sig.hsig.length === tag.hsig.length ? tag.hsig === sig.hsig : this.signForRecord(secret, domain, message).hsig === sig.hsig;
    }

    public witnessSigner(key: SimKey): WitnessSigner {
        return async (purpose, statement) => await Promise.resolve(this.sign(key.secret, EXTENSION_SUITE_DOMAIN, witnessMessage(purpose, statement)));
    }

    // The nth checkpoint key of a log author (0 the first, each later one a rotation), known from then on to the hosts'
    // checks as the author's: its identity document's key, as the host follows its rotations.
    public checkpointKeyOf(address: string, generation = 0): SimKey {
        const key = this.keyOf(`checkpoint ${address} ${String(generation)}`);
        const known = this.checkpointKeys.get(address) ?? new Map<string, SimKey>();
        known.set(key.key.hsig, key);
        this.checkpointKeys.set(address, known);
        return key;
    }

    // A checkpoint signed as a sandbox signs it: an s2s/2 extension payload under the key, at hsig/1's full length.
    public signCheckpoint(key: SimKey, body: string): HsigSig {
        return this.signForRecord(key.secret, EXTENSION_SUITE_DOMAIN, checkpointMessage(body));
    }

    // The host's own check of a checkpoint: signed by a key the author's identity has had. (Its signature's form is the
    // host's to read; the ledger holds it to hsig/1 itself, in checkpointSignedBy.)
    public readonly checkpoint: CheckpointVerifier = (checkpoint) => {
        const facts = parseCheckpointBody(checkpoint.body);
        const address = facts?.origin.split("/")[0] ?? "";
        const sig = SignatureForm.safeParse(checkpoint.sig);
        return sig.success && [...(this.checkpointKeys.get(address)?.values() ?? [])].some((key) => this.verifySync(EXTENSION_SUITE_DOMAIN, checkpointMessage(checkpoint.body), key.key, sig.data));
    };

    public get verifiers(): EntryVerifiers {
        return { verify: this.verify, checkpoint: this.checkpoint };
    }
}

export const T0 = Date.parse("2027-01-01T00:00:00.000Z");
const BLOB = niOf(sha256(utf8("intentic-ledger simulation genesis")));

export interface SimLedger {
    readonly genesis: Genesis;
    readonly ledger: string;
    readonly witnesses: readonly { readonly id: string; readonly key: SimKey; readonly operator: SimKey }[];
    readonly founder: SimKey;
    readonly founders: readonly SimKey[];
    readonly owners: readonly SimKey[];
    readonly verifier: string;
    // Log authors with an allocation, their checkpoint keys pinned at genesis.
    readonly authors: readonly string[];
}

export interface SimLedgerOptions {
    // Founders with an allocation each and no verifier or era at genesis: founder laws must list them (the governed
    // simulation, README Simulation). Left out, one founder without an allocation and the genesis verifier and era.
    readonly governed?: { readonly founders: number };
    // Log accounts `inp://author-<n>.sim` with an allocation and their first checkpoint key.
    readonly authors?: number;
}

// The amount a genesis gives each owner and author, and the genesis verifier (whose allocation pins its checkpoint key).
const SIM_ALLOCATION = 50_000_000;
const SIM_VERIFIER_ALLOCATION = 1_000_000;

// The era the genesis lists (and a governed ledger's founders add by law): every epoch of the runs, three committee members.
export const SIM_ERA = { fromEpoch: 0, toEpoch: 730, committee: ["inp://c0.sim", "inp://c1.sim", "inp://c2.sim"], threshold: 2 } as const;

// A ledger for the simulation: `witnesses` genesis witnesses each with its own operator, `owners` personhood accounts
// with an allocation, one founder, and one verifier listed for `person` and `operator` whose checkpoint key the genesis
// pins (with a small allocation).
export const simLedger = (crypto: SimCrypto, witnesses: number, owners: number, params: Partial<Params> = {}, options: SimLedgerOptions = {}): SimLedger => {
    const governed = options.governed;
    const founders = governed === undefined ? [crypto.keyOf("founder")] : Array.from({ length: governed.founders }, (_, at) => crypto.keyOf(`founder-${String(at)}`));
    const founder = founders[0] ?? crypto.keyOf("founder");
    const ownerKeys = Array.from({ length: owners }, (_, at) => crypto.keyOf(`owner-${String(at)}`));
    const list = Array.from({ length: witnesses }, (_, at) => ({
        id: `inp://w${String(at)}.sim`,
        key: crypto.keyOf(`witness-${String(at)}`),
        operator: crypto.keyOf(`operator-${String(at)}`),
    }));
    const verifier = "inp://verifier.sim";
    const authors = Array.from({ length: options.authors ?? 0 }, (_, at) => `author-${String(at)}.sim`);
    const accountOf = (key: SimKey): string => personhoodAccountOf(key.key) ?? "";
    const logAllocations = [
        ...(governed === undefined ? [{ account: verifier, amount: SIM_VERIFIER_ALLOCATION, checkpointKey: crypto.checkpointKeyOf("verifier.sim").key }] : []),
        ...authors.map((address) => ({ account: `inp://${address}`, amount: SIM_ALLOCATION, checkpointKey: crypto.checkpointKeyOf(address).key })),
    ];
    const genesis: Genesis = {
        v: 1,
        kind: "genesis",
        protocol: CONSENSUS_TIER,
        startsAt: new Date(T0).toISOString(),
        core: { version: "0.0.0", sha256: "00".repeat(32) },
        params: { ...DEFAULT_PARAMS, epochMs: 3_600_000, transfers: true, ...params },
        founders: founders.map((key) => ({ account: accountOf(key), key: key.key })),
        witnesses: list.map((entry) => ({ witness: entry.id, key: entry.key.key, operator: accountOf(entry.operator) })),
        verifiers: governed === undefined ? [{ account: verifier, ns: ["person", "operator"], capPerEpoch: 64, maxAssurance: "high" }] : [],
        eras: governed === undefined ? [{ era: 0, ...SIM_ERA, committee: [...SIM_ERA.committee] }] : [],
        allocations: [...[...(governed === undefined ? [] : founders), ...ownerKeys].map((key) => ({ account: accountOf(key), amount: SIM_ALLOCATION })), ...logAllocations],
        document: { "@id": BLOB },
    };
    return { genesis, ledger: ledgerIdOf(genesis), witnesses: list, founder, founders, owners: ownerKeys, verifier, authors: authors.map((address) => `inp://${address}`) };
};

// A write-once time record key, as a log account writes its transfers and burns at (13 base32 characters), drawn.
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
export const timeRkey = (random: Random): string => Array.from({ length: 13 }, () => BASE32[random.int(32)] ?? "a").join("");

// The record fields every consensus-tier record carries.
export interface RecordBase {
    "@context": typeof SCHEMA_ORG;
    additionalType: typeof CONSENSUS_TIER;
    ledger: string;
    previous?: string;
    fee?: number;
}
export const recordBase = (ledger: string, previous: string | undefined, fee?: number): RecordBase => {
    const base: RecordBase = { "@context": SCHEMA_ORG, additionalType: CONSENSUS_TIER, ledger };
    if (previous !== undefined) {
        base.previous = previous;
    }
    if (fee !== undefined && fee > 0) {
        base.fee = fee;
    }
    return base;
};

export interface Amount {
    readonly "@type": "MonetaryAmount";
    readonly currency: "uFAIRS";
    readonly value: number;
}
export const amount = (value: number): Amount => ({ "@type": "MonetaryAmount", currency: "uFAIRS", value });

export interface BuiltEntry {
    readonly proof: EntryProof;
    readonly id: string;
}
// A key-chain entry signed by `key`, carrying the key unless `withKey` is false.
export const keyEntry = (crypto: SimCrypto, key: SimKey, record: ConsensusRecord, withKey = true): BuiltEntry => {
    const unsigned: Omit<KeyChainEntry, "sig"> = { v: 1, account: personhoodAccountOf(key.key) ?? "", record };
    if (withKey) {
        unsigned.key = key.key;
    }
    const entry: KeyChainEntry = { ...unsigned, sig: crypto.sign(key.secret, KEY_CHAIN_DOMAIN, canonicalBytes(unsigned)) };
    return { proof: { kind: "key", key: entry }, id: keyChainEntryId(entry) };
};

export interface LogProof extends BuiltEntry {
    readonly size: number;
    readonly root: string;
}

// An AuthorizeAction naming `key` as the account's checkpoint key: its registration, or a rotation.
export const authorizeRecord = (ledger: string, previous: string | undefined, key: HsigPublicKey, fee?: number): ConsensusRecord => ({
    ...recordBase(ledger, previous, fee),
    "@type": "AuthorizeAction",
    checkpointKey: key,
});

// A log author's intentic-network/2 log, enough to show its consensus-tier entries as LogEntryProofs, its checkpoints
// signed with the key it uses now (rotate: `nextKey`, put the AuthorizeAction, show it, then `use` the new key).
export class SimLog {
    private readonly entries: Entry[] = [];
    private readonly keys: SimKey[];
    private signing: SimKey;
    public constructor(
        private readonly crypto: SimCrypto,
        public readonly address: string,
    ) {
        this.signing = crypto.checkpointKeyOf(address, 0);
        this.keys = [this.signing];
    }
    public get account(): string {
        return `inp://${this.address}`;
    }
    // The key its checkpoints are signed with now.
    public get key(): SimKey {
        return this.signing;
    }
    // A new key for a rotation, not used until `use`.
    public nextKey(): SimKey {
        const key = this.crypto.checkpointKeyOf(this.address, this.keys.length);
        this.keys.push(key);
        return key;
    }
    // Signs its checkpoints with one of its keys from now on.
    public use(key: HsigPublicKey): void {
        this.signing = this.keys.find((candidate) => candidate.key.hsig === key.hsig) ?? this.signing;
    }
    // Appends a put of `record` at the key its type's rule gives (a time key for burns and transfers).
    public put(record: ConsensusRecord, key: string, at: number): Entry {
        const entry: Entry = { v: 2, seq: this.entries.length, at: new Date(at).toISOString(), op: "put", key, record };
        this.entries.push(entry);
        return entry;
    }
    public checkpoint(size = this.entries.length): Checkpoint {
        const root = rootOf(this.entries.slice(0, size).map((entry) => entryLeaf(entry)));
        const body = checkpointBody({ origin: originOf(this.address), size, root, publishedAt: new Date(T0).toISOString() });
        return { body, sig: this.crypto.signCheckpoint(this.signing, body), fingerprint: this.address };
    }
    // The proof of entry `seq` in the log as it stands, with a consistency proof from a checkpoint of `fromSize`.
    public proof(seq: number, fromSize: number | undefined): LogProof {
        const leaves = this.entries.map((entry) => entryLeaf(entry));
        const entry = this.entries[seq];
        if (entry === undefined) {
            throw new Error(`no entry ${String(seq)}`);
        }
        const inclusion = inclusionProof(seq, leaves).map((hash) => toBase64(hash));
        const consistency = fromSize === undefined || fromSize === 0 ? [] : consistencyProof(fromSize, leaves).map((hash) => toBase64(hash));
        return {
            proof: { kind: "log", log: { account: this.account, entry, checkpoint: this.checkpoint(), inclusion, consistency } },
            id: toHex(entryLeaf(entry)),
            size: leaves.length,
            root: toHex(rootOf(leaves)),
        };
    }
}

export { targetRkey };
