import "@intentic/testing/dom";
import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, nextTick, ref } from "vue";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { diffInHand, diffQuery, type DiffSource } from "./diffReads";

/* A review on screen reads its diffs before they are pressed, and stops when it goes. */

const onScreen = ref(true);
jest.doMock(`../../../workbench/window/onScreen`, () => ({ onScreen }));
const { useDiffsAhead } = await import(`./useDiffsAhead`);

interface Row {
    readonly path: string;
    readonly revision: string;
}
const asked: string[][] = [];
const lots = jest.fn((rows: readonly Row[]): Promise<FileDiffs> => {
    asked.push(rows.map(({ path }) => path));
    return Promise.resolve({ diffs: rows.map(({ path }) => ({ diff: { after: path } })) });
});
const source: DiffSource<Row> = {
    query: ({ path, revision }) => diffQuery([`git.fileDiff`, { path }, UNPERSISTED, revision, `sbx`], () => Promise.resolve({ after: `${path} alone` }), revision),
    lot: ({ path }) => path.split(`/`)[0]!,
    lots: () => lots,
};

const rows = ref<readonly Row[]>([]);
const list = (count: number, revision = `r1`, repo = `root`): Row[] => Array.from({ length: count }, (_, index) => ({ path: `${repo}/f${index}`, revision }));
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) {
        await Promise.resolve();
        await nextTick();
    }
};

let scope = effectScope();
const start = (from: DiffSource<Row> = source) => scope.run(() => useDiffsAhead<Row>({ rows: () => rows.value, open: () => undefined, weight: () => 1, source: () => from }))!;

beforeEach(() => {
    queryClient.clear();
    asked.length = 0;
    lots.mockClear();
    onScreen.value = true;
    rows.value = [];
    scope = effectScope();
});
afterEach(() => scope.stop());

it(`reads the likeliest few first, and all of an ordinary review without being asked`, async () => {
    rows.value = list(40);
    start();
    await settle();

    expect(asked[0]).toHaveLength(8);
    expect(asked.flat().toSorted()).toEqual(rows.value.map(({ path }) => path).toSorted());
    expect(rows.value.every((row) => diffInHand(source.query(row)) !== undefined)).toBe(true);
});

it(`reads again only the file that changed`, async () => {
    rows.value = list(20);
    start();
    await settle();
    asked.length = 0;

    rows.value = rows.value.map((row, index) => (index === 5 ? { ...row, revision: `r2` } : row));
    await settle();

    expect(asked).toEqual([[`root/f5`]]);
});

it(`asks each repository for its own files`, async () => {
    rows.value = [...list(3, `r1`, `root`), ...list(3, `r1`, `site`)];
    start();
    await settle();

    expect(asked.every((lot) => new Set(lot.map((path) => path.split(`/`)[0])).size === 1)).toBe(true);
    expect(asked.flat()).toHaveLength(6);
});

it(`stands still while the window is off screen, and reads once it is back`, async () => {
    onScreen.value = false;
    rows.value = list(3);
    start();
    await settle();
    expect(asked).toEqual([]);

    onScreen.value = true;
    await settle();
    expect(asked.flat()).toHaveLength(3);
});

it(`stops at a lot that failed until the list changes, rather than asking a daemon having a moment again and again`, async () => {
    lots.mockRejectedValue(new Error(`gone`));
    rows.value = list(3);
    start();
    await settle();
    const failed = lots.mock.calls.length;
    await settle();
    expect(lots).toHaveBeenCalledTimes(failed);

    lots.mockImplementation((lot) => Promise.resolve({ diffs: lot.map(({ path }) => ({ diff: { after: path } })) }));
    rows.value = list(4);
    await settle();
    expect(rows.value.every((row) => diffInHand(source.query(row)) !== undefined)).toBe(true);
});

it(`reads the row under the pointer alone where the daemon has no route for several`, async () => {
    jest.useFakeTimers();
    rows.value = list(3);
    const ahead = start({ ...source, lots: () => undefined });
    ahead.near(rows.value[0]!);
    ahead.near(rows.value[1]!);
    await advanceTimersByTimeAsync(100);
    jest.useRealTimers();
    await settle();

    expect(rows.value.map((row) => diffInHand(source.query(row))?.after)).toEqual([undefined, `root/f1 alone`, undefined]);
});
