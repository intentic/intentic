import { keyIdOf } from "./author-id.js";
import { buildEnvelope, checkServed, huskOf } from "./envelope.js";
import { keyLogWith, record } from "./envelope.testing.js";
import {
    type AuthorHeads,
    clipHeads,
    coverageOf,
    duplicateCounts,
    flaggedKeys,
    gapsOf,
    headsOf,
    KeyHeadSchema,
    mergeHeads,
    missedCounts,
    rangesOf,
    rankHolders,
    RangesSchema,
    spotCheck,
    unionRanges,
    type Weight,
} from "./heads.js";
import { at, authorFor, deviceKeyOf, keySetFor, signerFor, verify } from "./identity.testing.js";

const A = `ik${"a".repeat(52)}`;
const B = `ik${"b".repeat(52)}`;
const K1 = `ik${"c".repeat(52)}`;
const K2 = `ik${"d".repeat(52)}`;
const counts = (author: string, signer: string, ns: readonly number[]) => ns.map((n) => ({ author, signer, n }));
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, offset) => from + offset);

describe("ranges", () => {
    it("writes counts as compact ranges, and the gaps up to a max", () => {
        expect(rangesOf([5, 1, 2, 3, 3, 9])).toEqual([
            [1, 3],
            [5, 5],
            [9, 9],
        ]);
        expect(gapsOf(rangesOf([...range(1, 22), ...range(24, 57)]), 60)).toEqual([
            [23, 23],
            [58, 60],
        ]);
        expect(gapsOf([], 3)).toEqual([[1, 3]]);
        expect(unionRanges([[1, 3]], [[4, 6]], [[10, 12]])).toEqual([
            [1, 6],
            [10, 12],
        ]);
    });

    it("parses only ascending ranges that neither overlap nor touch, and a head held within its max", () => {
        expect(RangesSchema.safeParse([[1, 3], [5, 9]]).success).toBe(true);
        for (const bad of [[[3, 1]], [[1, 3], [4, 5]], [[5, 6], [1, 2]], [[0, 2]]]) {
            expect(RangesSchema.safeParse(bad).success).toBe(false);
        }
        expect(KeyHeadSchema.safeParse({ key: K1, max: 5, held: [[1, 6]] }).success).toBe(false);
    });
});

describe("heads and coverage", () => {
    const full: readonly AuthorHeads[] = headsOf([...counts(A, K1, range(1, 57)), ...counts(B, K2, range(1, 10))]);
    const partial: readonly AuthorHeads[] = headsOf([...counts(A, K1, [...range(1, 22), ...range(24, 40)]), { author: A, signer: K1, n: 41, lane: "sealed" }]);

    it("counts the public lane only, per author and key", () => {
        expect(partial).toEqual([
            {
                author: A,
                keys: [
                    {
                        key: K1,
                        max: 40,
                        held: [
                            [1, 22],
                            [24, 40],
                        ],
                    },
                ],
            },
        ]);
    });

    it("merges several holders: the highest max any knows, every count any holds", () => {
        const other = headsOf(counts(A, K1, [23, 60]));
        expect(mergeHeads(partial, other)[0]?.keys[0]).toEqual({
            key: K1,
            max: 60,
            held: [
                [1, 40],
                [60, 60],
            ],
        });
    });

    it("ranks holders by coverage of the authors asked about, against the highest counts known", () => {
        const known = mergeHeads(full, partial);
        expect(coverageOf(partial, known, [A])).toMatchObject({ held: 39, known: 57 });
        expect(coverageOf(full, known, [A, B])).toMatchObject({ held: 67, known: 67, ratio: 1 });
        expect(coverageOf([], known, [B]).ratio).toBe(0);
        expect(coverageOf([], [], [A]).ratio).toBe(1);
        const ranked = rankHolders(
            [
                { holder: "partial", heads: partial },
                { holder: "full", heads: full },
            ],
            known,
            [A],
        );
        expect(ranked.map((holder) => holder.holder)).toEqual(["full", "partial"]);
    });

    it("cuts a key's counts to the bound it left the key log with", async () => {
        const alice = keySetFor("alice");
        const key = keyIdOf(alice.public.hsig) ?? "";
        const { log } = await authorFor(alice);
        const { author } = log.state;
        const state = keyLogWith(log.state, { [key]: { key: deviceKeyOf(alice), removed: { upTo: 30, sealedUpTo: 0 } } });
        const heads = headsOf([...counts(author, key, range(1, 50)), ...counts(author, K2, [1])])[0];
        expect(heads === undefined ? undefined : clipHeads(heads, state)).toEqual({ author, keys: [{ key, max: 30, held: [[1, 30]] }] });
    });

    it("counts a husk as held, so a holder that honours a deletion ranks with one that ignores it", async () => {
        const alice = keySetFor("alice");
        const signer = keyIdOf(alice.public.hsig) ?? "";
        const { log } = await authorFor(alice);
        const { author } = log.state;
        const post = (n: number) => buildEnvelope({ author, signer, n, at: at(n), record: record("SocialMediaPosting", { identifier: `post${n}`, text: "hello" }) }, signerFor(alice));
        const [first, second] = [await post(1), await post(2)];
        // One holder dropped the first post's content and serves its husk, which still verifies; the other kept it whole.
        const honours = [huskOf(first), second];
        const ignores = [first, second];
        expect(honours.every((served) => checkServed(served, log.state, verify).ok)).toBe(true);
        const heads = (served: readonly { readonly head: (typeof first)["head"] }[]) => headsOf(served.map((each) => each.head));
        expect(heads(honours)).toEqual(heads(ignores));
        expect(heads(honours)).toEqual([{ author, keys: [{ key: signer, max: 2, held: [[1, 2]] }] }]);
        expect(coverageOf(heads(honours), heads(ignores), [author]).ratio).toBe(1);
    });

    it("weighs each envelope as the reader says, so one that holds what matters outranks one that holds more", () => {
        const most = headsOf(counts(A, K1, range(1, 9)));
        const prized = headsOf(counts(A, K1, [8, 9, 10]));
        const known = mergeHeads(most, prized);
        const holders = [
            { holder: "most", heads: most },
            { holder: "prized", heads: prized },
        ];
        expect(rankHolders(holders, known, [A]).map((holder) => holder.holder)).toEqual(["most", "prized"]);
        // Count 10 of this key is worth a hundred of the others, as an envelope FairShares were burnt on would be.
        const weight: Weight = (author, signer, from, to) => to - from + 1 + (author === A && signer === K1 && from <= 10 && to >= 10 ? 99 : 0);
        const ranked = rankHolders(holders, known, [A], weight);
        expect(ranked.map((holder) => holder.holder)).toEqual(["prized", "most"]);
        expect(ranked.map((holder) => holder.coverage)).toMatchObject([
            { held: 102, known: 109 },
            { held: 9, known: 109 },
        ]);
        expect(coverageOf(most, known, [A], (_author, _signer, from, to) => to - from + 1)).toEqual(coverageOf(most, known, [A]));
    });

    it("asks a weight once per range, never once per count, however high a holder claims a key goes", () => {
        const top = Number.MAX_SAFE_INTEGER;
        const inflated: readonly AuthorHeads[] = [{ author: A, keys: [{ key: K1, max: top, held: [[1, 5], [7, top]] }] }];
        const asked: [number, number][] = [];
        const weight: Weight = (_author, _signer, from, to) => {
            asked.push([from, to]);
            return 2 * (to - from + 1);
        };
        const coverage = coverageOf(inflated, [], [A], weight);
        expect(asked).toEqual([[1, 5], [7, top], [1, top]]);
        expect(coverage).toMatchObject({ held: 2 * (top - 1), known: 2 * top });
        // Below zero counts as nothing, and without a weight every count is one, as before.
        expect(coverageOf(inflated, [], [A], () => -1)).toMatchObject({ held: 0, known: 0, ratio: 1 });
        expect(coverageOf(inflated, [], [A])).toMatchObject({ held: top - 1, known: top });
    });
});

describe("spot checks", () => {
    it("draws distinct counts only from what a holder claims to hold", () => {
        let seed = 0;
        const random = (length: number) => Uint8Array.from({ length }, () => (seed = (seed * 31 + 17) % 251));
        const held = rangesOf([...range(1, 22), ...range(24, 57)]);
        const asked = spotCheck({ held }, 8, random);
        expect(asked).toHaveLength(8);
        expect(new Set(asked).size).toBe(8);
        expect(asked.every((count) => count !== 23 && count >= 1 && count <= 57)).toBe(true);
        expect(spotCheck({ held: [[5, 6]] }, 8, random)).toEqual([5, 6]);
        expect(missedCounts(asked, [{ n: asked[0] ?? 0 }])).toEqual(asked.slice(1));
    });
});

describe("duplicate counts", () => {
    it("keeps both envelopes at one count and flags their key", () => {
        const duplicates = duplicateCounts([
            { author: A, signer: K1, n: 4, id: "02" },
            { author: A, signer: K1, n: 4, id: "01" },
            { author: A, signer: K1, n: 4, id: "01" },
            { author: A, signer: K1, n: 4, lane: "sealed", id: "03" },
            { author: A, signer: K2, n: 4, id: "04" },
        ]);
        expect(duplicates).toEqual([{ author: A, signer: K1, lane: "public", n: 4, ids: ["01", "02"] }]);
        expect(flaggedKeys(duplicates)).toEqual(new Set([K1]));
    });
});
