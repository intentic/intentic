import { elbow, portsAlong } from "./mapGeometry";

it.each([
    [`level with its cluster`, [50, 120], [50, 120]],
    [`kept apart`, [100, 100, 100], [100, 120, 140]],
    [`slid back as one run at the far end`, [190, 300, 400], [140, 160, 180]],
    [`held at the near end`, [-50], [20]],
])(`places each port %s`, (_how, wanted, placed) => {
    expect(portsAlong(wanted, 0, 200, 20)).toEqual(placed);
});

// Every line bound for one side turns on the shared spine, so lines merge there instead of crossing.
it.each([
    [{ x: 0, y: 0 }, { x: 100, y: 80 }, `M0 0 H40 Q50 0 50 10 V70 Q50 80 60 80 H100`],
    [{ x: 100, y: 80 }, { x: 0, y: 0 }, `M100 80 H60 Q50 80 50 70 V10 Q50 0 40 0 H0`],
    // A short rise tightens the corners rather than looping back on itself; level ends need none.
    [{ x: 0, y: 0 }, { x: 100, y: 6 }, `M0 0 H47 Q50 0 50 3 V3 Q50 6 53 6 H100`],
    [{ x: 0, y: 5 }, { x: 100, y: 5 }, `M0 5 H100`],
])(`turns once onto the spine from %o to %o`, (from, to, path) => {
    expect(elbow(from, to, 50)).toBe(path);
});
