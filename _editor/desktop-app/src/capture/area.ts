import type { Target } from "./capture";

// WHAT A FRAME LIES ON, in the picture's own whole pixels. Pure.

export interface Area {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface Point {
    readonly x: number;
    readonly y: number;
}

export type Size = readonly [number, number];

/** Smaller than this is a hand that shook while it clicked. */
export const LEAST = 4;

const clamp = (at: number, least: number, most: number): number => Math.min(Math.max(at, least), Math.max(least, most));

export const has = (area: Area, at: Point): boolean => at.x >= area.x && at.y >= area.y && at.x < area.x + area.width && at.y < area.y + area.height;

export const same = (one: Area, other: Area): boolean =>
    one.x === other.x && one.y === other.y && one.width === other.width && one.height === other.height;

/** From one corner to the other, on whole pixels of a picture of `size`. With `square`, as high as it is wide. */
export const between = (from: Point, to: Point, [width, height]: Size, square = false): Area => {
    let [dx, dy] = [to.x - from.x, to.y - from.y];
    if (square) {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        [dx, dy] = [dx < 0 ? -side : side, dy < 0 ? -side : side];
    }
    const [left, right] = [Math.min(from.x, from.x + dx), Math.max(from.x, from.x + dx)];
    const [top, foot] = [Math.min(from.y, from.y + dy), Math.max(from.y, from.y + dy)];
    const x = clamp(Math.floor(left), 0, width);
    const y = clamp(Math.floor(top), 0, height);
    return { x, y, width: clamp(Math.ceil(right), 0, width) - x, height: clamp(Math.ceil(foot), 0, height) - y };
};

/** Moved, and still all of it on the picture. */
export const moved = (area: Area, by: Point, [width, height]: Size): Area => ({
    ...area,
    x: Math.round(clamp(area.x + by.x, 0, width - area.width)),
    y: Math.round(clamp(area.y + by.y, 0, height - area.height)),
});

/** The edges a handle takes along, by the points of the compass. */
export const HANDLES = [`nw`, `n`, `ne`, `e`, `se`, `s`, `sw`, `w`] as const;
export type Handle = (typeof HANDLES)[number];

/** The area with the edges of `handle` moved, never through the ones across from them. */
export const resized = (area: Area, handle: Handle, by: Point, [width, height]: Size): Area => {
    let [left, top, right, foot] = [area.x, area.y, area.x + area.width, area.y + area.height];
    if (handle.includes(`w`)) {
        left = clamp(left + by.x, 0, right - LEAST);
    }
    if (handle.includes(`e`)) {
        right = clamp(right + by.x, left + LEAST, width);
    }
    if (handle.includes(`n`)) {
        top = clamp(top + by.y, 0, foot - LEAST);
    }
    if (handle.includes(`s`)) {
        foot = clamp(foot + by.y, top + LEAST, height);
    }
    const [x, y] = [Math.round(left), Math.round(top)];
    return { x, y, width: Math.round(right) - x, height: Math.round(foot) - y };
};

const of = (area: Area): number => area.width * area.height;

/** Two frames nobody can tell apart are one step. */
const near = (one: Area, other: Area): boolean => {
    const off = 3;
    return (
        Math.abs(one.x - other.x) <= off &&
        Math.abs(one.y - other.y) <= off &&
        Math.abs(one.x + one.width - other.x - other.width) <= off &&
        Math.abs(one.y + one.height - other.y - other.height) <= off
    );
};

/** What the pointer at `at` is on, the smallest first and all of the monitor last. A window hides what it lies over. */
export const under = (targets: readonly Target[], at: Point): Area[] => {
    const there = targets.filter((target) => has(target.area, at));
    const isCovered = there.some((target) => target.kind === `window`);
    const seen = there
        .filter((target) => !isCovered || target.kind === `window` || target.kind === `screen`)
        .map((target) => target.area)
        .toSorted((one, other) => of(one) - of(other));
    return seen.filter((area, nth) => nth === 0 || !near(area, seen[nth - 1]!));
};

/** Where a plate of `plate` goes by `area` of a `room`, all in one measure: under it, over it, or on its foot from inside. */
export const plateBy = (area: Area, plate: Size, room: Size, apart: number): Point => {
    const [wide, high] = plate;
    const x = clamp(area.x + (area.width - wide) / 2, apart, room[0] - wide - apart);
    const [below, above] = [area.y + area.height + apart, area.y - high - apart];
    if (below + high + apart <= room[1]) {
        return { x, y: below };
    }
    return { x, y: above >= apart ? above : clamp(area.y + area.height - high - apart, apart, room[1] - high - apart) };
};
