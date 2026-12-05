import { randomBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import { AuthorIdSchema, KeyIdSchema } from "./author-id.js";
import type { KeyLogState } from "./key-log.js";

/* HEADS AND COVERAGE: how complete a holder is, as pure functions over counts. Each device key numbers its public
   envelopes 1, 2, 3…, so for every key a holder can say the highest count it knows and which counts it holds, and the
   missing ones are gaps, written as compact ranges (`#1–57 except #23` is `held [[1, 22], [24, 57]]`, `max 57`).

   Gaps are expected: a registry may drop data, a device may lose a draft. A gap is never a reason to reject an envelope
   or distrust a holder. It is a reason to prefer another one: readers rank holders by coverage of the scope they asked
   for, per author the envelopes held against the highest count known for each of its keys, and check a holder's claim
   by asking it for a few counts it says it holds (`spotCheck`). The sealed lane is left out: its counts exist to bound
   a removed key, and nobody but a recipient should be able to tell how complete a holder's private envelopes are. */

const Count = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
// Inclusive [start, end] pairs. Mutable types, as JSON is: every function here returns fresh arrays.
export type Range = [number, number];
export type Ranges = Range[];
// What the functions here take: any ranges, read only.
export type RangesIn = readonly (readonly [number, number])[];

export const RANGES_MAX = 256;
export const HEAD_KEYS_MAX = 64;

const isNormal = (ranges: RangesIn): boolean => ranges.every(([start, end], at) => start <= end && (at === 0 || start > (ranges[at - 1]?.[1] ?? 0) + 1));
// Counts held, as inclusive ranges, ascending, apart from each other.
export const RangesSchema = z
    .array(z.tuple([Count, Count]))
    .max(RANGES_MAX)
    .refine(isNormal, { message: "ranges are [start, end] pairs, ascending, neither overlapping nor touching" });

// Ranges from counts in any order, duplicates allowed.
export const rangesOf = (counts: Iterable<number>): Ranges => {
    const out: [number, number][] = [];
    for (const count of [...new Set(counts)].toSorted((a, b) => a - b)) {
        const last = out.at(-1);
        if (last !== undefined && count === last[1] + 1) {
            last[1] = count;
        } else {
            out.push([count, count]);
        }
    }
    return out;
};

const normal = (ranges: RangesIn): Ranges => {
    const out: [number, number][] = [];
    for (const [start, end] of ranges.toSorted((a, b) => a[0] - b[0])) {
        const last = out.at(-1);
        if (last !== undefined && start <= last[1] + 1) {
            last[1] = Math.max(last[1], end);
        } else {
            out.push([start, end]);
        }
    }
    return out;
};

export const unionRanges = (...sets: readonly RangesIn[]): Ranges => normal(sets.flat());
export const sizeOf = (ranges: RangesIn): number => ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0);
export const rangesHave = (ranges: RangesIn, count: number): boolean => ranges.some(([start, end]) => count >= start && count <= end);
// The part of `ranges` up to `max`.
export const clipRanges = (ranges: RangesIn, max: number): Ranges => ranges.flatMap(([start, end]): Range[] => (start > max ? [] : [[start, Math.min(end, max)]]));
// The counts from 1 to `max` that `held` lacks.
export const gapsOf = (held: RangesIn, max: number): Ranges => {
    const gaps: Range[] = [];
    let next = 1;
    for (const [start, end] of clipRanges(held, max)) {
        if (start > next) {
            gaps.push([next, start - 1]);
        }
        next = end + 1;
    }
    return next <= max ? [...gaps, [next, max]] : gaps;
};

// One key's head at one holder: the highest count it knows, and the counts it holds (stubs of erased ones included).
export const KeyHeadSchema = z
    .object({ key: KeyIdSchema, max: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), held: RangesSchema })
    .catchall(z.json())
    .refine(({ max, held }) => (held.at(-1)?.[1] ?? 0) <= max, { message: "a key's held counts end at or before its max" });
export type KeyHead = z.infer<typeof KeyHeadSchema>;
export const AuthorHeadsSchema = z.object({ author: AuthorIdSchema, keys: z.array(KeyHeadSchema).max(HEAD_KEYS_MAX) }).catchall(z.json());
export type AuthorHeads = z.infer<typeof AuthorHeadsSchema>;

// What a holder holds, one item per envelope or stub: who, which key, which count, which lane.
export interface Counted {
    readonly author: string;
    readonly signer: string;
    readonly n: number;
    readonly lane?: "sealed" | undefined;
}

const keysOf = (heads: Map<string, Map<string, KeyHead>>, author: string): Map<string, KeyHead> => {
    const keys = heads.get(author) ?? new Map<string, KeyHead>();
    heads.set(author, keys);
    return keys;
};
const asList = (heads: Map<string, Map<string, KeyHead>>): readonly AuthorHeads[] =>
    [...heads].map(([author, keys]) => ({ author, keys: [...keys.values()].toSorted((a, b) => (a.key < b.key ? -1 : 1)) }));

// The heads of what a holder holds, public lane only.
export const headsOf = (items: readonly Counted[]): readonly AuthorHeads[] => {
    const counts = new Map<string, Map<string, number[]>>();
    for (const item of items.filter((counted) => counted.lane !== "sealed")) {
        const keys = counts.get(item.author) ?? new Map<string, number[]>();
        keys.set(item.signer, [...(keys.get(item.signer) ?? []), item.n]);
        counts.set(item.author, keys);
    }
    const heads = new Map<string, Map<string, KeyHead>>();
    for (const [author, keys] of counts) {
        for (const [key, ns] of keys) {
            keysOf(heads, author).set(key, { key, max: Math.max(...ns), held: rangesOf(ns) });
        }
    }
    return asList(heads);
};

// Heads from several holders as one: per key the highest max any of them knows, and every count any of them holds.
// A max is only as good as the envelope at it: a reader trusts one once someone has shown it that envelope.
export const mergeHeads = (...lists: readonly (readonly AuthorHeads[])[]): readonly AuthorHeads[] => {
    const heads = new Map<string, Map<string, KeyHead>>();
    for (const { author, keys } of lists.flat()) {
        const merged = keysOf(heads, author);
        for (const head of keys) {
            const held = merged.get(head.key);
            merged.set(head.key, held === undefined ? head : { key: head.key, max: Math.max(held.max, head.max), held: unionRanges(held.held, head.held) });
        }
    }
    return asList(heads);
};

// Heads cut to the author's key log: a key's counts above the bound it left with are void, so they count for nothing.
export const clipHeads = (heads: AuthorHeads, state: KeyLogState): AuthorHeads => ({
    author: heads.author,
    keys: heads.keys.flatMap((head) => {
        const record = state.keys.get(head.key);
        if (record === undefined) {
            return [];
        }
        const max = record.removed === undefined ? head.max : Math.min(head.max, record.removed.upTo);
        return [{ key: head.key, max, held: clipRanges(head.held, max) }];
    }),
});

export interface AuthorCoverage {
    readonly author: string;
    readonly held: number;
    readonly known: number;
}
export interface Coverage {
    readonly held: number;
    readonly known: number;
    // held / known, 1 when nothing is known.
    readonly ratio: number;
    readonly authors: readonly AuthorCoverage[];
}

// A holder's coverage of the authors asked about, against what is known (merged heads from every holder heard): per
// key, the counts it holds from 1 to the highest count known.
export const coverageOf = (holder: readonly AuthorHeads[], known: readonly AuthorHeads[], authors: readonly string[]): Coverage => {
    const merged = new Map(mergeHeads(known, holder).map((heads) => [heads.author, heads]));
    const mine = new Map(holder.map((heads) => [heads.author, new Map(heads.keys.map((head) => [head.key, head]))]));
    const per = [...new Set(authors)].map((author): AuthorCoverage => {
        const keys = merged.get(author)?.keys ?? [];
        const held = keys.reduce((sum, head) => sum + sizeOf(clipRanges(mine.get(author)?.get(head.key)?.held ?? [], head.max)), 0);
        return { author, held, known: keys.reduce((sum, head) => sum + head.max, 0) };
    });
    const held = per.reduce((sum, item) => sum + item.held, 0);
    const knownTotal = per.reduce((sum, item) => sum + item.known, 0);
    return { held, known: knownTotal, ratio: knownTotal === 0 ? 1 : held / knownTotal, authors: per };
};

// Holders best first for a scope: by coverage ratio, then by envelopes held, then by name for a stable order.
export const rankHolders = <T extends { readonly holder: string; readonly heads: readonly AuthorHeads[] }>(
    holders: readonly T[],
    known: readonly AuthorHeads[],
    authors: readonly string[],
): readonly (T & { readonly coverage: Coverage })[] =>
    holders
        .map((holder) => ({ ...holder, coverage: coverageOf(holder.heads, known, authors) }))
        .toSorted((a, b) => b.coverage.ratio - a.coverage.ratio || b.coverage.held - a.coverage.held || (a.holder < b.holder ? -1 : 1));

// The count at a position among the held ones, the first held count being position 0.
const countAt = (held: RangesIn, position: number): number | undefined => {
    let left = position;
    for (const [start, end] of held) {
        if (left <= end - start) {
            return start + left;
        }
        left -= end - start + 1;
    }
    return undefined;
};

// Up to `count` distinct counts drawn at random from what a holder claims to hold of a key: what to ask it for. A holder
// that cannot answer with envelopes that verify at those counts claimed more than it has.
export const spotCheck = (head: { readonly held: RangesIn }, count: number, random: (length: number) => Uint8Array = randomBytes): readonly number[] => {
    const total = sizeOf(head.held);
    const picked = new Set<number>();
    const want = Math.min(count, total);
    while (picked.size < want) {
        const word = random(6).reduce((sum, byte) => sum * 256 + byte, 0);
        const drawn = countAt(head.held, word % total);
        if (drawn !== undefined) {
            picked.add(drawn);
        }
    }
    return [...picked].toSorted((a, b) => a - b);
};

// The counts asked for that the answer did not hold (the caller has verified what it got).
export const missedCounts = (asked: readonly number[], answered: readonly Pick<Counted, "n">[]): readonly number[] => {
    const got = new Set(answered.map((item) => item.n));
    return asked.filter((count) => !got.has(count));
};

// Two different envelopes at one key, lane and count: both are kept, and the key is flagged, since an honest device never
// signs twice at a count (a restored device takes a new key).
export interface DuplicateCount {
    readonly author: string;
    readonly signer: string;
    readonly lane: "public" | "sealed";
    readonly n: number;
    readonly ids: readonly string[];
}
export const duplicateCounts = (items: readonly (Counted & { readonly id: string })[]): readonly DuplicateCount[] => {
    const bySlot = new Map<string, { readonly item: Counted; readonly ids: Set<string> }>();
    for (const item of items) {
        const slot = `${item.author} ${item.signer} ${item.lane ?? "public"} ${item.n}`;
        const held = bySlot.get(slot) ?? { item, ids: new Set<string>() };
        held.ids.add(item.id);
        bySlot.set(slot, held);
    }
    return [...bySlot.values()]
        .filter(({ ids }) => ids.size > 1)
        .map(({ item, ids }) => ({ author: item.author, signer: item.signer, lane: item.lane === "sealed" ? "sealed" : "public", n: item.n, ids: [...ids].toSorted() }));
};
// The keys any duplicate flags.
export const flaggedKeys = (duplicates: readonly DuplicateCount[]): ReadonlySet<string> => new Set(duplicates.map((duplicate) => duplicate.signer));
