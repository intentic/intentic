import { firstRun } from "../firstScreen";

// Pins what an empty board shows: always the lanes, with a first run's slot and lane lines until anything was ever
// started, and never on the archive.

it(`is a first run until anything was started, and a cleared board after`, () => {
    expect(firstRun(false, false)).toBe(true);
    expect(firstRun(true, false)).toBe(false);
});

it(`is never a first run while the archive stands in Finished`, () => {
    expect([firstRun(false, true), firstRun(true, true)]).toEqual([false, false]);
});
