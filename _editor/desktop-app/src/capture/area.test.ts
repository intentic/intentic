import { type Area, between, moved, plateBy, resized, under } from "./area";
import type { Target } from "./capture";

const area = (x: number, y: number, width: number, height: number): Area => ({ x, y, width, height });
const size = [100, 80] as const;

// What a drag comes to, in every direction, and past the picture's edge.
it(`frames whole pixels between two corners, whichever way they were drawn, and none off the picture`, () => {
    expect(between({ x: 10.4, y: 20 }, { x: 30.2, y: 41 }, size)).toEqual(area(10, 20, 21, 21));
    expect(between({ x: 30, y: 40 }, { x: 10, y: 20 }, size)).toEqual(area(10, 20, 20, 20));
    expect(between({ x: 90, y: 70 }, { x: 400, y: -5 }, size)).toEqual(area(90, 0, 10, 70));
    expect(between({ x: 50, y: 50 }, { x: 40, y: 47 }, size, true)).toEqual(area(40, 40, 10, 10));
});

it(`keeps a frame that is moved or resized on the picture, and never turns it inside out`, () => {
    expect(moved(area(80, 10, 20, 20), { x: 15, y: -30 }, size)).toEqual(area(80, 0, 20, 20));
    expect(resized(area(10, 10, 20, 20), `nw`, { x: 100, y: -100 }, size)).toEqual(area(26, 0, 4, 30));
    expect(resized(area(10, 10, 20, 20), `se`, { x: 200, y: 5 }, size)).toEqual(area(10, 10, 90, 25));
});

// The steps the wheel goes through.
it(`offers what is under the pointer from the smallest out, once each, and only a window's own frame where one covers a page`, () => {
    const page: Target[] = [
        { kind: `screen`, area: area(0, 0, 100, 80) },
        { kind: `tab`, area: area(0, 10, 100, 70) },
        { kind: `part`, area: area(20, 20, 40, 40) },
        { kind: `part`, area: area(21, 21, 38, 38) },
        { kind: `part`, area: area(30, 30, 10, 10) },
    ];
    expect(under(page, { x: 32, y: 32 })).toEqual([area(30, 30, 10, 10), area(21, 21, 38, 38), area(0, 10, 100, 70), area(0, 0, 100, 80)]);
    expect(under(page, { x: 5, y: 5 })).toEqual([area(0, 0, 100, 80)]);
    const covered: Target[] = [...page, { kind: `window`, area: area(25, 25, 50, 50) }];
    expect(under(covered, { x: 32, y: 32 })).toEqual([area(25, 25, 50, 50), area(0, 0, 100, 80)]);
});

it(`puts the tools under the frame, over it at the screen's foot, and inside one that is as high as the screen`, () => {
    const plate = [40, 10] as const;
    expect(plateBy(area(10, 10, 60, 20), plate, size, 5)).toEqual({ x: 20, y: 35 });
    expect(plateBy(area(10, 50, 60, 28), plate, size, 5)).toEqual({ x: 20, y: 35 });
    expect(plateBy(area(0, 0, 100, 80), plate, size, 5)).toEqual({ x: 30, y: 65 });
});
