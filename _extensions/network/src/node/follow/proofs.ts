import type { Hash } from "@intentic/network-protocol";
import { sha256 } from "@noble/hashes/sha2.js";

/* INCLUSION PROOFS FOR MANY LEAVES OF ONE TREE. The protocol's `inclusionProof` recomputes subtree roots from every leaf
   for each proof, which is right for one record and quadratic for a follower handing out every entry of a range it just
   verified. Here the tree's levels are built once, bottom up, an unpaired last node rising unchanged (which builds the
   same tree as RFC 6962's split at the largest power of two), and each proof is read off them: the sibling at every level
   where there is one, from the leaf up, as `inclusionProof` orders it (proofs.test.ts holds the two equal). */

const NODE_PREFIX = Uint8Array.of(1);

const nodeHash = (left: Hash, right: Hash): Hash => {
    const bytes = new Uint8Array(1 + left.length + right.length);
    bytes.set(NODE_PREFIX, 0);
    bytes.set(left, 1);
    bytes.set(right, 1 + left.length);
    return sha256(bytes);
};

export type Prover = (index: number) => Hash[];

export const proverFor = (leaves: readonly Hash[]): Prover => {
    const levels: Hash[][] = [[...leaves]];
    for (let below = levels[0] ?? []; below.length > 1; ) {
        const above: Hash[] = [];
        for (let at = 0; at < below.length; at += 2) {
            const left = below[at];
            const right = below[at + 1];
            if (left !== undefined) {
                above.push(right === undefined ? left : nodeHash(left, right));
            }
        }
        levels.push(above);
        below = above;
    }
    return (index) => {
        if (!Number.isSafeInteger(index) || index < 0 || index >= leaves.length) {
            throw new RangeError(`leaf ${index} is not in a tree of ${leaves.length}`);
        }
        const proof: Hash[] = [];
        let at = index;
        for (const level of levels.slice(0, -1)) {
            const sibling = level[at ^ 1];
            if (sibling !== undefined) {
                proof.push(sibling);
            }
            at = Math.floor(at / 2);
        }
        return proof;
    };
};
