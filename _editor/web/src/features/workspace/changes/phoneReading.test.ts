import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import type { Row } from "./changeRows";
import { type ReadRow, usePhoneReading } from "./phoneReading";

const row = (path: string, side: Row[`side`] = `unstaged`): Row => ({ repo: `root`, side, path });
const change = (path: string): GitChange => ({ path, status: `modified` });

// A list the test moves rows about in, and what reading it opened.
const list = (...start: Row[]) => {
    const state = { rows: start, opened: [] as string[] };
    const find = (asked: Row): ReadRow | undefined => {
        const now = state.rows.find((candidate) => candidate.path === asked.path);
        return now === undefined ? undefined : { row: now, change: change(now.path) };
    };
    const reading = usePhoneReading({ rows: () => state.rows, find, open: (read) => state.opened.push(read.row.path) });
    return { state, reading };
};

it(`keeps its place and its order while the file read moves to another side`, () => {
    const { state, reading } = list(row(`a.ts`), row(`b.ts`), row(`c.ts`));
    reading.begin(row(`b.ts`));
    // Staged, b.ts now leads the list.
    state.rows = [row(`b.ts`, `staged`), row(`a.ts`), row(`c.ts`)];
    reading.step(1);
    expect(state.opened).toEqual([`c.ts`]);
    reading.step(-1);
    expect(reading.current.value?.row).toEqual(row(`b.ts`, `staged`));
    expect([reading.index.value, reading.total.value]).toEqual([1, 3]);
});

it(`passes over a file gone since, and stays put with nothing left that way`, () => {
    const { state, reading } = list(row(`a.ts`), row(`b.ts`), row(`c.ts`));
    reading.begin(row(`a.ts`));
    state.rows = [row(`a.ts`), row(`c.ts`)];
    reading.step(1);
    expect(state.opened).toEqual([`c.ts`]);
    reading.step(1);
    reading.step(-1);
    state.rows = [];
    reading.step(1);
    expect(state.opened).toEqual([`c.ts`, `a.ts`]);
});
