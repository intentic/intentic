import "@intentic/testing/dom";
import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import { diffInHand, diffQuery, type DiffSource } from "../../../models/changes/ahead/diffReads";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { diffWishes } from "./diffWishes";

/* A review not on screen is read a lot at a time, and a file that changed costs its own diff and no other's. */

interface Row {
    readonly path: string;
    readonly revision: string;
}
const lots = jest.fn((rows: readonly Row[]): Promise<FileDiffs> => Promise.resolve({ diffs: rows.map(({ path }) => ({ diff: { after: path } })) }));
const source: DiffSource<Row> = {
    query: ({ path, revision }) => diffQuery([`git.fileDiff`, { path }, UNPERSISTED, revision, `sbx`], () => Promise.resolve({ after: `${path} alone` }), revision),
    lot: () => `root`,
    lots: () => lots,
};
const rows = (count: number): Row[] => Array.from({ length: count }, (_, index) => ({ path: `f${index}`, revision: `r1` }));

beforeEach(() => {
    queryClient.clear();
    lots.mockClear();
});

it(`asks for a review in a few lots, each held once it is read`, async () => {
    const wishes = diffWishes(`diff`, `near`, rows(60), source);
    expect(wishes).toHaveLength(3);
    expect(wishes.map((wish) => wish.have())).toEqual([false, false, false]);

    for (const wish of wishes) {
        await wish.read();
    }

    expect(wishes.map((wish) => wish.have())).toEqual([true, true, true]);
    expect(lots).toHaveBeenCalledTimes(3);
});

it(`reads the one file that changed, as a wish of its own to the loader`, async () => {
    const [first] = diffWishes(`diff`, `near`, rows(10), source);
    await first!.read();
    lots.mockClear();

    const moved = rows(10).map((row, index) => (index === 4 ? { ...row, revision: `r2` } : row));
    const [next] = diffWishes(`diff`, `near`, moved, source);
    expect(next!.key).not.toBe(first!.key);
    expect(next!.have()).toBe(false);
    await next!.read();

    expect(lots.mock.calls).toEqual([[[{ path: `f4`, revision: `r2` }]]]);
    expect(next!.have()).toBe(true);
});

it(`asks again for the files a full answer stopped short of`, async () => {
    lots.mockImplementationOnce((asked) => Promise.resolve({ diffs: asked.slice(0, 3).map(({ path }) => ({ diff: { after: path } })) }));
    const [wish] = diffWishes(`diff`, `near`, rows(5), source);
    await wish!.read();

    expect(wish!.have()).toBe(true);
    expect(rows(5).every((row) => diffInHand(source.query(row)) !== undefined)).toBe(true);
});

it(`reads row by row from a daemon without the route`, async () => {
    const wishes = diffWishes(`diff`, `near`, rows(3), { ...source, lots: () => undefined });
    expect(wishes).toHaveLength(3);
    await wishes[1]!.read();

    expect(wishes.map((wish) => wish.have())).toEqual([false, true, false]);
});
