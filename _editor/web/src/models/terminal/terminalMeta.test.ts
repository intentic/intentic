import "@intentic/testing/dom";
import { openAccountPartition, resetAccountPartitionForTests, terminalMetaKey } from "../../app/storage/browserStorage";
import { storedTerminalMetas } from "./terminalMeta";

// Overrides are read back per terminal: a stored entry this build cannot draw (a color or icon it no longer offers, a
// value of the wrong kind) costs that terminal its override and leaves the others as they were. They were cast whole,
// so a retired color reached the pill as an undefined swatch.

const KEY = terminalMetaKey(`sbx-1`);
const held = (raw: string): ReturnType<typeof storedTerminalMetas> => {
    localStorage.setItem(KEY, raw);
    return storedTerminalMetas(KEY);
};

beforeEach(() => {
    localStorage.clear();
    resetAccountPartitionForTests();
});

it(`keeps the overrides this build can draw and drops each one it cannot`, () => {
    const stored = JSON.stringify({
        "web-1": { label: `api`, color: `cyan`, icon: `star` },
        "web-2": { color: `teal` },
        "web-3": { label: 7 },
        "web-4": `blue`,
    });

    expect(held(stored)).toEqual({ "web-1": { label: `api`, color: `cyan`, icon: `star` } });
});

it(`reads nothing stored, text that is not JSON, or a list, as no overrides`, () => {
    expect([storedTerminalMetas(KEY), held(`{oops`), held(`[1,2]`)]).toEqual([{}, {}, {}]);
});

// (2026-12-23) Read and written past the account's drawer, the names moved into it at the next sign-in, where nothing
// looked for them.
it(`finds the names an account gave after it signed out and in again, and shows another account none of them`, () => {
    localStorage.setItem(KEY, JSON.stringify({ "web-1": { label: `api` } }));
    openAccountPartition(`anna`);
    expect(storedTerminalMetas(KEY)).toEqual({ "web-1": { label: `api` } });
    openAccountPartition(`sam`);
    expect(storedTerminalMetas(KEY)).toEqual({});
    openAccountPartition(`anna`);
    expect(storedTerminalMetas(KEY)).toEqual({ "web-1": { label: `api` } });
});
