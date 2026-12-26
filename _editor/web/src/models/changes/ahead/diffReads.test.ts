// jsdom: the sandbox client these reads import touches browser globals at import.
import "@intentic/testing/dom";
import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { ref } from "vue";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { diffInHand, diffQuery, type DiffSource, lastDiff, readDiff, readLot, worthReading } from "./diffReads";

/* What a press rests on: a diff read ahead is there when the row is pressed, whatever was written elsewhere meanwhile. */

interface Row {
    readonly path: string;
    readonly revision?: string;
}

const single = jest.fn((path: string): Promise<FileDiff> => Promise.resolve({ after: `${path} alone` }));
const lots = jest.fn((rows: readonly Row[]): Promise<FileDiffs> => Promise.resolve({ diffs: rows.map(({ path }) => ({ diff: { after: `${path} in a lot` } })) }));

// The app's own keys end in the active sandbox's ref, not its id.
const sandbox = ref(`sbx`);
const source: DiffSource<Row> = {
    query: ({ path, revision }) =>
        diffQuery([`git.fileDiff`, { path }, UNPERSISTED, ...(revision === undefined ? [] : [revision]), sandbox], () => single(path), revision),
    lot: () => `root`,
    lots: () => lots,
};
const a1 = source.query({ path: `a`, revision: `r1` });
const a2 = source.query({ path: `a`, revision: `r2` });

const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } => Promise.withResolvers<T>();

beforeEach(() => {
    queryClient.clear();
    single.mockClear();
    lots.mockClear();
});

describe(`a row filed under its revision`, () => {
    it(`stays in hand through a write that did not touch it`, async () => {
        await readLot(source, [{ path: `a`, revision: `r1` }]);

        await queryClient.invalidateQueries({ queryKey: [`git.fileDiff`] });

        expect(diffInHand(a1)).toEqual({ after: `a in a lot` });
        await expect(readDiff(a1)).resolves.toEqual({ after: `a in a lot` });
        expect(single).not.toHaveBeenCalled();
    });

    it(`is another read once the file has moved on, with the version before it there to draw meanwhile`, async () => {
        await readDiff(a1);

        expect(diffInHand(a2)).toBeUndefined();
        expect(lastDiff(a2)).toEqual({ after: `a alone` });
    });

    it(`lets go of the version before it as it lands, so a file rewritten all day keeps one`, async () => {
        await readDiff(a1);
        await readDiff(source.query({ path: `b`, revision: `r1` }));
        await readDiff(a2);

        expect(queryClient.getQueryState(a1.queryKey)).toBeUndefined();
        expect(diffInHand(a2)).toEqual({ after: `a alone` });
        expect(diffInHand(source.query({ path: `b`, revision: `r1` }))).toEqual({ after: `b alone` });
    });
});

it(`takes a row without a revision out of hand at the next write, since nothing says which file it was to`, async () => {
    const plain = source.query({ path: `a` });
    await readDiff(plain);
    expect(diffInHand(plain)).toEqual({ after: `a alone` });

    await queryClient.invalidateQueries({ queryKey: [`git.fileDiff`] });

    expect(diffInHand(plain)).toBeUndefined();
    expect(lastDiff(plain)).toEqual({ after: `a alone` });
    expect(worthReading(plain)).toBe(true);
});

describe(`a lot`, () => {
    const rows: readonly Row[] = [
        { path: `a`, revision: `r1` },
        { path: `b`, revision: `r1` },
        { path: `c`, revision: `r1` },
    ];
    const [a, b, c] = rows.map((row) => source.query(row)) as [typeof a1, typeof a1, typeof a1];

    it(`files each row where a press looks for it, in one request`, async () => {
        await expect(readLot(source, rows)).resolves.toBe(true);

        expect(lots).toHaveBeenCalledTimes(1);
        expect([a, b, c].map((query) => diffInHand(query)?.after)).toEqual([`a in a lot`, `b in a lot`, `c in a lot`]);
    });

    it(`leaves a file it was refused to the press that opens it, and asks again for those it did not reach`, async () => {
        lots.mockResolvedValueOnce({ diffs: [{ diff: { after: `a in a lot` } }, {}] });

        await expect(readLot(source, rows)).resolves.toBe(true);

        expect([a, b, c].map(worthReading)).toEqual([false, false, true]);
        await expect(readDiff(b)).resolves.toEqual({ after: `b alone` });
    });

    it(`that brought nothing says so, whatever it answered, so nobody asks for it over and over`, async () => {
        lots.mockResolvedValueOnce({ diffs: [] });

        await expect(readLot(source, rows)).resolves.toBe(false);
    });

    it(`does not keep a pressed row waiting for the rest of the lot`, async () => {
        const answer = deferred<FileDiffs>();
        lots.mockReturnValueOnce(answer.promise);
        const lot = readLot(source, rows);

        await expect(readDiff(b)).resolves.toEqual({ after: `b alone` });

        expect(single.mock.calls).toEqual([[`b`]]);
        answer.resolve({ diffs: [{ diff: { after: `a in a lot` } }, { diff: { after: `b in a lot` } }, { diff: { after: `c in a lot` } }] });
        await lot;
        expect(diffInHand(b)).toEqual({ after: `b alone` });
        expect(diffInHand(c)).toEqual({ after: `c in a lot` });
    });

    it(`that never came says so, and fails no row somebody pressed meanwhile`, async () => {
        const answer = deferred<FileDiffs>();
        lots.mockReturnValueOnce(answer.promise);
        const alone = deferred<FileDiff>();
        single.mockReturnValueOnce(alone.promise);
        const lot = readLot(source, rows);
        const pressed = readDiff(b);

        answer.reject(new Error(`gone`));
        alone.resolve({ after: `b alone` });

        await expect(pressed).resolves.toEqual({ after: `b alone` });
        await expect(lot).resolves.toBe(false);
        expect(worthReading(a)).toBe(true);
    });
});
