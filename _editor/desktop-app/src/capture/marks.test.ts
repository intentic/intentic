import { begun, counted, done, inOrder, type Mark, markAt, readMarks, redone, shifted, undone } from "./marks";
import { clock } from "./capture";

const RED = `#f04438`;
const box: Mark = { kind: `box`, colour: RED, area: { x: 10, y: 10, width: 100, height: 60 } };
const arrow: Mark = { kind: `arrow`, colour: RED, from: { x: 200, y: 200 }, to: { x: 300, y: 200 } };
const step = (nth: number): Mark => ({ kind: `step`, colour: RED, at: { x: 50, y: 40 }, nth });
const hidden: Mark = { kind: `hide`, colour: RED, area: { x: 0, y: 0, width: 5, height: 5 } };

it(`picks up the topmost mark at its line, and not a box by what it is drawn round`, () => {
    const marks = [box, arrow, step(1)];
    expect([
        markAt(marks, { x: 12, y: 40 }, 1),
        markAt(marks, { x: 250, y: 205 }, 1),
        markAt(marks, { x: 50, y: 40 }, 1),
        markAt(marks, { x: 90, y: 40 }, 1),
    ]).toEqual([0, 1, 2, -1]);
    expect(shifted(arrow, { x: -10, y: 5 })).toEqual({ ...arrow, from: { x: 190, y: 205 }, to: { x: 290, y: 205 } });
});

it(`counts the steps on, and closes the count up when one is taken off`, () => {
    const [, second, third] = counted([step(0), step(0), step(0)]);
    expect(counted([second!, box, third!]).map((mark) => (mark.kind === `step` ? mark.nth : mark.kind))).toEqual([1, `box`, 2]);
});

it(`undoes, redoes, and forgets what was undone once something else is drawn`, () => {
    const two = done(done(begun([]), [box]), [box, arrow]);
    expect(undone(two).now).toEqual([box]);
    expect(redone(undone(two)).now).toEqual([box, arrow]);
    expect(done(undone(two), [box, box]).ahead).toEqual([]);
    expect(undone(begun([box])).now).toEqual([box]);
});

// A hidden part covers the picture, never an arrow that points at it.
it(`hides from under everything else that is drawn, and goes on from marks kept before`, () => {
    expect(inOrder([box, hidden, arrow])).toEqual([hidden, box, arrow]);
    expect(readMarks(JSON.stringify([box]))).toEqual([box]);
    expect([readMarks(``), readMarks(`{}`)]).toEqual([[], []]);
});

it(`says how long a recording is`, () => {
    expect([7.9, 750, 3723, -1].map(clock)).toEqual([`0:07`, `12:30`, `1:02:03`, `0:00`]);
});
