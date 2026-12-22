import type { BlockMap } from "./car.js";
import { CborLink, type CborMap, type CborValue, compareKeys, decodeCbor, isCborInteger, isCborList, isCborMap } from "./cbor.js";
import { cidString } from "./cid.js";

/* AN ATPROTO MERKLE SEARCH TREE, read from a root CID over blocks already checked against their CIDs: each node is
   `{ l, e: [{ p, k, v, t }] }`, `l` the subtree of keys before the first entry, each entry's key the first `p` bytes of
   the key before it plus `k`, its value `v`, and `t` the subtree of keys between it and the next entry. Following the
   keys' order down from the root either finds the key (its value CID), proves it is not there (the subtree it would sit
   in is empty), or stops at a block the proof did not include. */

// Each answer names the nodes it read on the way (their CIDs' string form, root first): the blocks a proof needs.
export type MstAnswer =
    | { readonly kind: `found`; readonly value: Uint8Array; readonly path: readonly string[] }
    | { readonly kind: `absent`; readonly path: readonly string[] }
    | { readonly kind: `missing-block`; readonly cid: string; readonly path: readonly string[] };

interface Entry {
    readonly key: Uint8Array;
    readonly value: Uint8Array;
    readonly tree: Uint8Array | null;
}
interface MstNode {
    readonly left: Uint8Array | null;
    readonly entries: readonly Entry[];
}

const MAX_DEPTH = 128;
const utf8 = new TextEncoder();

const linkOrNull = (value: CborValue | undefined): Uint8Array | null => {
    if (value === null) {
        return null;
    }
    if (value instanceof CborLink) {
        return value.bytes;
    }
    throw new Error(`malformed MST node: a subtree is neither a CID nor null`);
};

const entryOf = (raw: CborValue, previous: Uint8Array | undefined): Entry => {
    if (!isCborMap(raw)) {
        throw new Error(`malformed MST node: an entry is not a map`);
    }
    const prefix = raw.get(`p`);
    const suffix = raw.get(`k`);
    const value = raw.get(`v`);
    if (!isCborInteger(prefix) || prefix < 0 || prefix > (previous?.length ?? 0) || !(suffix instanceof Uint8Array) || !(value instanceof CborLink)) {
        throw new Error(`malformed MST node: an entry lacks its prefix, key or value`);
    }
    const key = new Uint8Array([...(previous ?? new Uint8Array()).subarray(0, prefix), ...suffix]);
    if (previous !== undefined && compareBytes(previous, key) >= 0) {
        throw new Error(`malformed MST node: keys out of order`);
    }
    return { key, value: value.bytes, tree: linkOrNull(raw.get(`t`)) };
};

// Bytewise order, the order an MST keeps its keys in (not DAG-CBOR's length-first map order).
const compareBytes = (left: Uint8Array, right: Uint8Array): number => {
    const length = Math.min(left.length, right.length);
    const prefix = compareKeys(left.subarray(0, length), right.subarray(0, length));
    return prefix === 0 ? left.length - right.length : prefix;
};

const nodeOf = (raw: CborMap): MstNode => {
    const list = raw.get(`e`);
    if (!isCborList(list)) {
        throw new Error(`malformed MST node: no entry list`);
    }
    const entries: Entry[] = [];
    for (const item of list) {
        entries.push(entryOf(item, entries.at(-1)?.key));
    }
    return { left: linkOrNull(raw.get(`l`)), entries };
};

// Where a key leads within one node: its value, or the subtree it would sit in (null: nowhere, so it is absent).
const stepIn = (node: MstNode, key: Uint8Array): { readonly found: Uint8Array } | { readonly next: Uint8Array | null } => {
    let next = node.left;
    for (const entry of node.entries) {
        const order = compareBytes(key, entry.key);
        if (order === 0) {
            return { found: entry.value };
        }
        if (order < 0) {
            break;
        }
        next = entry.tree;
    }
    return { next };
};

export const mstLookup = (root: Uint8Array, key: string, blocks: BlockMap): MstAnswer => {
    const wanted = utf8.encode(key);
    const path: string[] = [];
    let at: Uint8Array | null = root;
    for (let depth = 0; depth < MAX_DEPTH && at !== null; depth++) {
        const cid = cidString(at);
        const block = blocks.get(cid);
        if (block === undefined) {
            return { kind: `missing-block`, cid, path };
        }
        path.push(cid);
        const raw = decodeCbor(block);
        if (!isCborMap(raw)) {
            throw new Error(`malformed MST node: not a map`);
        }
        const step = stepIn(nodeOf(raw), wanted);
        if (`found` in step) {
            return { kind: `found`, value: step.found, path };
        }
        at = step.next;
    }
    if (at !== null) {
        throw new Error(`the MST is deeper than ${MAX_DEPTH} levels`);
    }
    return { kind: `absent`, path };
};
