import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { CborLink, type CborValue, encodeCbor } from "./cbor.js";
import { writeCar } from "./car.js";
import { cidOf, cidString, DAG_CBOR } from "./cid.js";
import type { CachedIdentity, IdentityCache } from "./identity-cache.js";
import type { AtprotoCurve } from "./multikey.js";

/* GENERATED ATPROTO REPOSITORIES for the verifier's suites: a key on either curve, an MST built by the protocol's own
   layering (SHA-256 leading zero bits, two per layer), a signed commit, and the CAR a PDS would serve for one record. */

const BASE58 = `123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`;
// A key as a DID document publishes it: `z`, then base58btc of its curve's multicodec prefix and compressed point.
const multikeyOf = (curve: AtprotoCurve, publicKey: Uint8Array): string => {
    let value = BigInt(`0x${curve === `secp256k1` ? `e701` : `8024`}${Buffer.from(publicKey).toString(`hex`)}`);
    let text = ``;
    for (; value > 0n; value /= 58n) {
        text = BASE58[Number(value % 58n)] + text;
    }
    return `z${text}`;
};

// An identity cache in memory, for a suite with no store.
export const memoryIdentityCache = (): IdentityCache => {
    const entries = new Map<string, CachedIdentity>();
    return {
        identity: (key) => entries.get(key),
        setIdentity: (key, kind, document, fetchedAt) => void entries.set(key, { kind, document, fetchedAt }),
    };
};

export interface TestKey {
    readonly curve: AtprotoCurve;
    readonly secretKey: Uint8Array;
    readonly publicKey: Uint8Array;
    readonly multibase: string;
}

export const testKey = (curve: AtprotoCurve, seed: number): TestKey => {
    const lib = curve === `secp256k1` ? secp256k1 : p256;
    const secretKey = sha256(new Uint8Array([seed, curve.length]));
    const publicKey = lib.getPublicKey(secretKey, true);
    return { curve, secretKey, publicKey, multibase: multikeyOf(curve, publicKey) };
};

export const signBytes = (key: TestKey, message: Uint8Array): Uint8Array => (key.curve === `secp256k1` ? secp256k1 : p256).sign(message, key.secretKey, { prehash: true, lowS: true, format: `compact` });

// The malleable twin of a low-S signature (s → n - s): valid ECDSA, refused by ATProto.
export const highS = (key: TestKey, signature: Uint8Array): Uint8Array => {
    const order = (key.curve === `secp256k1` ? secp256k1 : p256).Point.Fn.ORDER;
    const s = BigInt(`0x${Buffer.from(signature.subarray(32)).toString(`hex`)}`);
    return new Uint8Array([...signature.subarray(0, 32), ...Buffer.from((order - s).toString(16).padStart(64, `0`), `hex`)]);
};

export const layerOf = (key: string): number => {
    let zeros = 0;
    for (const byte of sha256(new TextEncoder().encode(key))) {
        const leading = byte === 0 ? 8 : Math.clz32(byte) - 24;
        zeros += leading;
        if (leading < 8) {
            break;
        }
    }
    return Math.floor(zeros / 2);
};

interface Leaf {
    readonly key: Uint8Array;
    readonly value: Uint8Array;
    readonly layer: number;
}

const put = (blocks: Map<string, Uint8Array>, value: CborValue): Uint8Array => {
    const bytes = encodeCbor(value);
    const cid = cidOf(DAG_CBOR, bytes);
    blocks.set(cidString(cid), bytes);
    return cid;
};

const sharedPrefix = (left: Uint8Array, right: Uint8Array): number => {
    let at = 0;
    while (at < left.length && at < right.length && left[at] === right[at]) {
        at++;
    }
    return at;
};

const buildNode = (leaves: readonly Leaf[], layer: number, blocks: Map<string, Uint8Array>): Uint8Array | null => {
    if (leaves.length === 0) {
        return null;
    }
    const entries: { key: Uint8Array; value: Uint8Array; tree: Uint8Array | null }[] = [];
    let left: Uint8Array | null = null;
    let run: Leaf[] = [];
    const close = (): void => {
        const tree = buildNode(run, layer - 1, blocks);
        const last = entries.at(-1);
        if (last === undefined) {
            left = tree;
        } else {
            last.tree = tree;
        }
        run = [];
    };
    for (const leaf of leaves) {
        if (leaf.layer === layer) {
            close();
            entries.push({ key: leaf.key, value: leaf.value, tree: null });
        } else {
            run.push(leaf);
        }
    }
    close();
    let previous: Uint8Array = new Uint8Array();
    const e = entries.map((entry) => {
        const p = sharedPrefix(previous, entry.key);
        previous = entry.key;
        return new Map<string, CborValue>([[`k`, entry.key.slice(p)], [`p`, p], [`t`, entry.tree === null ? null : new CborLink(entry.tree)], [`v`, new CborLink(entry.value)]]);
    });
    return put(blocks, new Map<string, CborValue>([[`e`, e], [`l`, left === null ? null : new CborLink(left)]]));
};

// An MST over `entries` (key → value CID); its root CID, with every node in `blocks`.
export const buildMst = (entries: ReadonlyMap<string, Uint8Array>, blocks: Map<string, Uint8Array>): Uint8Array => {
    const leaves = [...entries]
        .map(([key, value]) => ({ key: new TextEncoder().encode(key), value, layer: layerOf(key) }))
        .sort((left, right) => Buffer.compare(left.key, right.key));
    const top = Math.max(0, ...leaves.map((leaf) => leaf.layer));
    return buildNode(leaves, top, blocks) ?? put(blocks, new Map<string, CborValue>([[`e`, []], [`l`, null]]));
};

export interface TestRepo {
    readonly commit: Uint8Array;
    readonly root: Uint8Array;
    readonly blocks: Map<string, Uint8Array>;
    // Each record's CID, by `<collection>/<rkey>`.
    readonly records: ReadonlyMap<string, Uint8Array>;
}

export interface RepoOptions {
    readonly did: string;
    readonly key: TestKey;
    readonly records: ReadonlyMap<string, CborValue>;
    readonly rev?: string;
    // Sign as if the commit said these instead (a commit naming another DID, a forged signature).
    readonly signature?: (unsigned: Uint8Array) => Uint8Array;
}

export const buildRepo = ({ did, key, records, rev = `3lzzzzzzzzz22`, signature }: RepoOptions): TestRepo => {
    const blocks = new Map<string, Uint8Array>();
    const cids = new Map([...records].map(([path, record]) => [path, put(blocks, record)] as const));
    const root = buildMst(cids, blocks);
    const unsigned = new Map<string, CborValue>([[`data`, new CborLink(root)], [`did`, did], [`prev`, null], [`rev`, rev], [`version`, 3]]);
    const bytes = encodeCbor(unsigned);
    const sig = signature?.(bytes) ?? signBytes(key, bytes);
    const commit = put(blocks, new Map([...unsigned, [`sig`, sig]]));
    return { commit, root, blocks, records: cids };
};

// A CARv1 with one root and these blocks, in order.
export const carOf = (root: Uint8Array, blocks: Iterable<readonly [Uint8Array, Uint8Array]>): Uint8Array => writeCar(root, [...blocks].map(([cid, bytes]) => [cidString(cid), bytes] as const));

// The CAR of a whole test repository, commit as root.
export const repoCar = (repo: TestRepo, leaveOut: ReadonlySet<string> = new Set()): Uint8Array => {
    return writeCar(repo.commit, [...repo.blocks].filter(([cid]) => !leaveOut.has(cid)));
};

export const postRecord = (text: string): CborValue => new Map<string, CborValue>([[`$type`, `app.bsky.feed.post`], [`createdAt`, `2026-11-30T12:00:00.000Z`], [`text`, text]]);

export const didDocument = (did: string, key: TestKey, handle: string, pds = `https://pds.example.com`) => ({
    "@context": [`https://www.w3.org/ns/did/v1`, `https://w3id.org/security/multikey/v1`],
    id: did,
    alsoKnownAs: [`at://${handle}`],
    verificationMethod: [{ id: `${did}#atproto`, type: `Multikey`, controller: did, publicKeyMultibase: key.multibase }],
    service: [{ id: `#atproto_pds`, type: `AtprotoPersonalDataServer`, serviceEndpoint: pds }],
});
