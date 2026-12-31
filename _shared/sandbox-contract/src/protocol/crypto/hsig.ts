import { ed25519 } from "@noble/curves/ed25519.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_256s } from "@noble/post-quantum/slh-dsa.js";
import {
    ED25519_PUBLIC_BYTES,
    ED25519_SEED_BYTES,
    ED25519_SIG_BYTES,
    HSIG_ROOT_SEED_BYTES,
    HSIG_SEED_BYTES,
    MLDSA87_PUBLIC_BYTES,
    MLDSA87_SIG_BYTES,
    SIG_PREFIX,
    SLHDSA256S_PUBLIC_BYTES,
    SLHDSA256S_SIG_BYTES,
} from "./suites.js";

// hsig/1 and hsig-root/1: hybrid signatures. Each pairs Ed25519 with a post-quantum
// algorithm over the same bytes, and verifies only when both halves do, so it holds while either family does. hsig/1's
// partner is ML-DSA-87, quick enough to sign every token and envelope; hsig-root/1's is SLH-DSA-SHA2-256s, which rests on
// hash functions alone and takes seconds to sign, for the few keys that anchor the rest (a recovery key, the release key).
//
// Every signature names its domain: the bytes signed are "intentic-sig/1 <domain>\n" then the message, so one made for a
// grant never verifies as one for a ticket. Both post-quantum halves are FIPS 204/205 "pure" signatures with an empty
// context string, so any conforming implementation (aws-lc in `_shared/pq-suite`) verifies them.

export type SigSuite = "hsig/1" | "hsig-root/1";

// The slice of the noble signer interface used here, named so the table's type does not reach into noble's internals.
interface PostQuantumSigner {
    readonly keygen: (seed: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
    readonly sign: (message: Uint8Array, secretKey: Uint8Array, opts?: { extraEntropy?: false }) => Uint8Array;
    readonly verify: (sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => boolean;
}

interface PostQuantumHalf {
    readonly algorithm: PostQuantumSigner;
    readonly publicBytes: number;
    readonly sigBytes: number;
    readonly seedBytes: number;
}

const MLDSA87: PostQuantumHalf = { algorithm: ml_dsa87, publicBytes: MLDSA87_PUBLIC_BYTES, sigBytes: MLDSA87_SIG_BYTES, seedBytes: HSIG_SEED_BYTES };
const SLHDSA256S: PostQuantumHalf = {
    algorithm: slh_dsa_sha2_256s,
    publicBytes: SLHDSA256S_PUBLIC_BYTES,
    sigBytes: SLHDSA256S_SIG_BYTES,
    seedBytes: HSIG_ROOT_SEED_BYTES,
};
const POST_QUANTUM = { "hsig/1": MLDSA87, "hsig-root/1": SLHDSA256S } as const satisfies Record<SigSuite, PostQuantumHalf>;

// A signer's public key: its Ed25519 key and its post-quantum key, raw.
export interface HsigPublicKey {
    readonly ed25519: Uint8Array;
    readonly pq: Uint8Array;
}

// A signer's key pair: the public half and the two secret keys (Ed25519's seed, the post-quantum secret expanded).
export interface HsigKeyPair {
    readonly suite: SigSuite;
    readonly public: HsigPublicKey;
    readonly ed25519: Uint8Array;
    readonly pq: Uint8Array;
}

// A signature: both halves, raw.
export interface HsigSignature {
    readonly ed25519: Uint8Array;
    readonly pq: Uint8Array;
}

// A copy of `bytes[start, end)`. Never `bytes.slice`: on a Node Buffer that is a view into its pool, so a key read from one
// would change under the caller's feet when the pool is reused.
const copyOf = (bytes: Uint8Array, start: number, end?: number): Uint8Array => Uint8Array.prototype.slice.call(bytes, start, end);

// A domain is lowercase words a reader can name; no whitespace, so it can never run into the message.
const DOMAIN = /^[a-z0-9][a-z0-9:/._-]{0,99}$/u;

// What is actually signed: the prefix, the domain and a newline, then the message.
export const hsigSignedBytes = (domain: string, message: Uint8Array): Uint8Array => {
    if (!DOMAIN.test(domain)) {
        throw new Error(`intentic-sig/1: "${domain}" is not a signature domain`);
    }
    return concatBytes(utf8ToBytes(`${SIG_PREFIX} ${domain}\n`), message);
};

// The key pair a seed derives: Ed25519's 32-byte seed first, then the post-quantum algorithm's (32 bytes for ML-DSA-87,
// 96 for SLH-DSA-SHA2-256s). The seed is all a holder has to store.
export const hsigKeyPairFromSeed = (suite: SigSuite, seed: Uint8Array): HsigKeyPair => {
    const { algorithm, seedBytes } = POST_QUANTUM[suite];
    if (seed.length !== seedBytes) {
        throw new Error(`${suite}: the seed is ${seed.length} bytes, not ${seedBytes}`);
    }
    const edSeed = copyOf(seed, 0, ED25519_SEED_BYTES);
    const pq = algorithm.keygen(copyOf(seed, ED25519_SEED_BYTES));
    return { suite, public: { ed25519: ed25519.getPublicKey(edSeed), pq: pq.publicKey }, ed25519: edSeed, pq: pq.secretKey };
};

// How long a suite's seed is.
export const hsigSeedBytes = (suite: SigSuite): number => POST_QUANTUM[suite].seedBytes;

// Signs `message` under `domain`. The post-quantum half is hedged (fresh randomness mixed in) unless `deterministic` is
// set, which only the golden vectors want.
export const hsigSign = (domain: string, message: Uint8Array, keys: HsigKeyPair, deterministic = false): HsigSignature => {
    const bytes = hsigSignedBytes(domain, message);
    const pq = POST_QUANTUM[keys.suite].algorithm.sign(bytes, keys.pq, deterministic ? { extraEntropy: false } : {});
    return { ed25519: ed25519.sign(bytes, keys.ed25519), pq };
};

const verifiesWith = (verify: () => boolean): boolean => {
    try {
        return verify();
    } catch {
        // a domain that is none, or a point the library cannot read, throws; it verifies nothing.
        return false;
    }
};

// True only when both halves verify over the domain's bytes with these public keys; anything malformed is false.
export const hsigVerify = (suite: SigSuite, domain: string, message: Uint8Array, sig: HsigSignature, key: HsigPublicKey): boolean => {
    const { algorithm, publicBytes, sigBytes } = POST_QUANTUM[suite];
    if (
        sig.ed25519.length !== ED25519_SIG_BYTES ||
        sig.pq.length !== sigBytes ||
        key.ed25519.length !== ED25519_PUBLIC_BYTES ||
        key.pq.length !== publicBytes
    ) {
        return false;
    }
    return verifiesWith(() => {
        const bytes = hsigSignedBytes(domain, message);
        // RFC 8032's strict reading, not ZIP 215's: no second encoding of a point, and no key of small order, under which
        // a signature made with no secret verifies.
        return ed25519.verify(sig.ed25519, bytes, key.ed25519, { zip215: false }) && algorithm.verify(sig.pq, bytes, key.pq);
    });
};

// The public key and the signature as one string of bytes each, Ed25519's half first: what a wire field carries.
export const hsigPublicToBytes = (key: HsigPublicKey): Uint8Array => concatBytes(key.ed25519, key.pq);
export const hsigSigToBytes = (sig: HsigSignature): Uint8Array => concatBytes(sig.ed25519, sig.pq);

// The public key a wire field's bytes stand for under `suite`, or undefined when they are the wrong length.
export const hsigPublicFromBytes = (suite: SigSuite, bytes: Uint8Array): HsigPublicKey | undefined =>
    bytes.length === ED25519_PUBLIC_BYTES + POST_QUANTUM[suite].publicBytes
        ? { ed25519: copyOf(bytes, 0, ED25519_PUBLIC_BYTES), pq: copyOf(bytes, ED25519_PUBLIC_BYTES) }
        : undefined;

// The signature a wire field's bytes stand for under `suite`, or undefined when they are the wrong length.
export const hsigSigFromBytes = (suite: SigSuite, bytes: Uint8Array): HsigSignature | undefined =>
    bytes.length === ED25519_SIG_BYTES + POST_QUANTUM[suite].sigBytes
        ? { ed25519: copyOf(bytes, 0, ED25519_SIG_BYTES), pq: copyOf(bytes, ED25519_SIG_BYTES) }
        : undefined;
