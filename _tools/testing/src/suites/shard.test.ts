import { inShard, shardOf } from "./shard.js";

test("reads a part of a whole, and an unset or empty value as the whole run", () => {
    expect(["2/3", "1/1", undefined, ""].map(shardOf)).toEqual([{ index: 2, count: 3 }, { index: 1, count: 1 }, undefined, undefined]);
});

test.each(["0/3", "4/3", "2", "/3", "1/0", "a/b", "1/3 "])("refuses %p rather than guess which tests to run", (raw) => {
    expect(() => shardOf(raw)).toThrow(`SUITES_SHARD is "${raw}"`);
});

test("puts every file in exactly one part, and no part takes most of them", () => {
    const paths = Array.from({ length: 300 }, (_, i) => `src/area-${String(i % 37)}/module-${String(i)}.test.ts`);
    const parts = [1, 2, 3].map((index) => paths.filter((path) => inShard(path, { index, count: 3 })));
    expect(parts.flat().toSorted()).toEqual(paths.toSorted());
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThan(150);
});
