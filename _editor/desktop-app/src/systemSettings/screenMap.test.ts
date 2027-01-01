import { boundsOf, crossings, type Direction, landing, mapScale, nudged, type Placed } from "./screenMap";

const placed = (name: string, x: number, y: number, width = 1920, height = 1080): Placed => ({ name, x, y, width, height });
const laptop = placed(`eDP-1`, 0, 0);

it(`puts a screen let go of at the nearest edge, in line where that is near`, () => {
    const lands = (x: number, y: number) => landing(placed(`tv`, x, y), [laptop]);
    expect(lands(2300, 40)).toEqual({ x: 1920, y: 0 });
    expect(lands(1700, 40)).toEqual({ x: 1920, y: 0 });
    expect(lands(-2500, -30)).toEqual({ x: -1920, y: 0 });
    expect(lands(60, -900)).toEqual({ x: 0, y: -1080 });
    // Not near a line, it stays where the hand left it along the edge.
    expect(lands(2000, 400)).toEqual({ x: 1920, y: 400 });
    // Past the end of the edge the pointer would have no way over.
    expect(lands(2100, 1200)).toEqual({ x: 1920, y: 980 });
});

it(`lines up tops, bottoms and middles of screens of two sizes`, () => {
    const lands = (y: number) => landing(placed(`tv`, 2000, y, 3840, 2160), [laptop]).y;
    expect(lands(20)).toBe(0);
    expect(lands(-1100)).toBe(-1080);
    expect(lands(-500)).toBe(-540);
});

it(`never lands one screen on another`, () => {
    const row = [laptop, placed(`DP-1`, 1920, 0)];
    expect(landing(placed(`tv`, 1900, 30), row)).toEqual({ x: 1920, y: 1080 });
    expect(landing(placed(`tv`, 3000, 10), row)).toEqual({ x: 3840, y: 0 });
});

it(`takes a screen along its edge with the arrow keys, and over to the other side`, () => {
    const goes = (at: Placed, direction: Direction) => nudged(at, [laptop], direction);
    const right = placed(`tv`, 1920, 0);
    expect(goes(right, `left`)).toEqual({ x: -1920, y: 0 });
    expect(goes(right, `right`)).toEqual({ x: 1920, y: 0 });
    expect(goes(right, `down`)).toEqual({ x: 1920, y: 141 });
    expect(goes(right, `up`)).toEqual({ x: 1920, y: -141 });
    expect(goes(placed(`tv`, 1920, 980), `down`)).toEqual({ x: 1820, y: 1080 });
    expect(goes(placed(`tv`, 0, 1080), `up`)).toEqual({ x: 0, y: -1080 });
});

it(`says where the pointer goes over`, () => {
    expect(crossings([laptop, placed(`tv`, 1920, 300)])).toEqual([{ between: `eDP-1 tv`, x: 1920, y: 300, width: 0, height: 780 }]);
    expect(crossings([laptop, placed(`tv`, -400, -1080)])).toEqual([{ between: `eDP-1 tv`, x: 0, y: 0, width: 1520, height: 0 }]);
    expect(crossings([laptop, placed(`tv`, 1920, 1080)])).toEqual([]);
    expect(crossings([laptop, placed(`tv`, 2000, 0)])).toEqual([]);
});

it(`draws them as big as they fit with room to drag one, and no bigger than one need be`, () => {
    const both = [laptop, placed(`tv`, 1920, 0, 3840, 2160)];
    expect(boundsOf(both)).toEqual({ x: 0, y: 0, width: 5760, height: 2160 });
    expect(mapScale(both, { width: 2000, height: 1000 })).toBeCloseTo(200 / 3840);
    expect(mapScale(both, { width: 2000, height: 100 })).toBeCloseTo(100 / 2700);
    expect(mapScale(both, { width: 300, height: 1000 })).toBeCloseTo(300 / 6720);
});
