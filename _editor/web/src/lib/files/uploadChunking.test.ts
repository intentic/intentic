import { CHUNK_BYTES, chunkItems, dedupeByPath } from "./uploadChunking";

it(`keeps only the last of the files dropped onto one path, in the order those stand`, () => {
    const dropped = [`x1`, `y2`, `x3`, `z4`, `y5`];
    expect(dedupeByPath(dropped, (file) => file[0]!)).toEqual([`x3`, `z4`, `y5`]);
});

it(`fills a chunk up to its bytes and its count, a file over the cap going alone`, () => {
    const sizes = (...of: number[]) => chunkItems(of.map((size) => ({ size }))).map((chunk) => chunk.map(({ size }) => size));
    expect(sizes()).toEqual([]);
    expect(sizes(1, CHUNK_BYTES - 1, 1, CHUNK_BYTES + 1, 2)).toEqual([[1, CHUNK_BYTES - 1], [1], [CHUNK_BYTES + 1], [2]]);
    expect(sizes(...Array.from({ length: 401 }, () => 1)).map((chunk) => chunk.length)).toEqual([200, 200, 1]);
});
