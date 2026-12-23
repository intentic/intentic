import { inShard, shardOf } from "./shard.js";

describe("shardOf", () => {
    test("reads a part of a whole, and an unset or empty value as the whole run", () => {
        expect(shardOf("2/3")).toEqual({ index: 2, count: 3 });
        expect(shardOf("1/1")).toEqual({ index: 1, count: 1 });
        expect(shardOf(undefined)).toBeUndefined();
        expect(shardOf("")).toBeUndefined();
    });

    test.each(["0/3", "4/3", "2", "2/", "/3", "1/0", "a/b", "1/3 ", "-1/3"])("refuses %p rather than guess which tests to run", (raw) => {
        expect(() => shardOf(raw)).toThrow(`SUITES_SHARD is "${raw}"`);
    });
});

describe("inShard", () => {
    const paths = Array.from({ length: 2_000 }, (_, i) => `src/area-${String(i % 37)}/module-${String(i)}.test.ts`);

    test("puts every file in exactly one part, and spreads them evenly", () => {
        const parts = [1, 2, 3].map((index) => paths.filter((path) => inShard(path, { index, count: 3 })));
        expect(parts.flat().toSorted()).toEqual(paths.toSorted());
        for (const part of parts) {
            expect(part.length).toBeGreaterThan(paths.length / 3 - 100);
            expect(part.length).toBeLessThan(paths.length / 3 + 100);
        }
    });

    test("keeps a file in its part whatever other files there are", () => {
        // Pinned, so a change of the hash is seen to move every file's timings and quarantined tests to other lanes.
        expect(["src/a.test.ts", "src/b.test.ts", "src/c.test.ts", "src/d.test.ts"].map((path) => [1, 2, 3].find((index) => inShard(path, { index, count: 3 })))).toEqual(
            [1, 2, 2, 2],
        );
    });
});
