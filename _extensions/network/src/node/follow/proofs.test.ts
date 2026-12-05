import { inclusionProof, leafHash, rootOf, toHex, verifyInclusion } from "@intentic/network-protocol";
import { proverFor } from "./proofs.js";

describe(`inclusion proofs read off the tree's levels`, () => {
    it(`equal the protocol's for every leaf of trees of 1 to 40 leaves, and verify`, () => {
        for (let size = 1; size <= 40; size++) {
            const leaves = Array.from({ length: size }, (_, at) => leafHash(Uint8Array.of(at, size)));
            const prove = proverFor(leaves);
            const root = rootOf(leaves);
            for (let index = 0; index < size; index++) {
                const proof = prove(index);
                expect(proof.map(toHex)).toEqual(inclusionProof(index, leaves).map(toHex));
                expect(verifyInclusion(index, size, leaves[index] ?? new Uint8Array(), proof, root)).toBe(true);
            }
        }
    });

    it(`refuses a leaf outside the tree`, () => {
        expect(() => proverFor([leafHash(Uint8Array.of(1))])(1)).toThrow(RangeError);
    });
});
