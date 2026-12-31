import { placementOf } from "./extensionPlacement";

// What the sandbox did about one extension among many, said for the whole of it whichever of its parts it was.

const at = `2026-12-30T09:00:00.000Z`;

it(`says nothing of one that shares its thread as it always did, or that began on its own`, () => {
    expect(placementOf({})).toBeUndefined();
    expect(placementOf({ backend: { state: `running`, runsIn: `thread` }, processes: [{ name: `gateway`, state: `running`, runsIn: `pool` }] })).toBeUndefined();
});

it(`says that one runs apart from the others and what it did, and nothing more is asked of anybody`, () => {
    expect(placementOf({ backend: { state: `running`, runsIn: `thread`, movedOut: { at, why: `it called process.exit` } } })).toEqual({
        stopped: false,
        line: `Runs apart from the others: it called process.exit`,
    });
});

it(`says that one is stopped before that another part of it was moved`, () => {
    expect(
        placementOf({
            backend: { state: `running`, runsIn: `thread`, movedOut: { at, why: `it called process.exit` } },
            processes: [{ name: `gateway`, state: `error`, runsIn: `thread`, movedOut: { at, why: `one` }, switchedOff: { at, why: `it ran out of memory` } }],
        }),
    ).toEqual({ stopped: true, line: `Stopped: it ran out of memory` });
});
