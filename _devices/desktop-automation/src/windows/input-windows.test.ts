import { clickActs, dragActs, scrollActs, withoutDrop } from "../pointer-acts.js";
import { hostSteps, pinchPaths } from "./input-windows.js";

/* The steps the Windows host is sent, four numbers each: 0 a move, 1 a button or the wheel with what lets go of it, 2 a key,
   3 a rest. The host itself needs a Windows desktop. */

const fours = (steps: readonly number[]): number[][] => Array.from({ length: steps.length / 4 }, (_, at) => steps.slice(at * 4, at * 4 + 4));

test("a press names what lets go of it, and a held key surrounds the click", () => {
    expect(fours(hostSteps(clickActs({ x: 10.4, y: 19.6 }, "right", { holding: ["ctrl"] }, 40)))).toEqual([
        [0, 10, 20, 0],
        [2, 0x11, 1, 0],
        [3, 20, 0, 0],
        [1, 0x0008, 0, 0x0010],
        [3, 20, 0, 0],
        [1, 0x0010, 0, 0],
        [3, 20, 0, 0],
        [2, 0x11, 0, 0],
    ]);
});

test("the wheel turns toward the person for down, to the right for right, and by part of a notch", () => {
    const wheel = (direction: "up" | "down" | "left" | "right", amount: number) => fours(hostSteps(scrollActs({ x: 0, y: 0 }, direction, amount)))[1];
    expect(wheel("down", 2)).toEqual([1, 0x0800, -240, 0]);
    expect(wheel("up", 0.25)).toEqual([1, 0x0800, 30, 0]);
    expect(wheel("right", 1)).toEqual([1, 0x01000, 120, 0]);
    expect(wheel("left", 1)).toEqual([1, 0x01000, -120, 0]);
});

test("a drag passes through every point with the button down, and ends with it up", () => {
    const steps = fours(
        hostSteps(
            withoutDrop(
                dragActs([
                    { x: 0, y: 0 },
                    { x: 100, y: 0 },
                    { x: 100, y: 80 },
                ]),
            ),
        ),
    );
    const down = steps.findIndex(([kind, flag]) => kind === 1 && flag === 0x0002);
    const up = steps.findIndex(([kind, flag]) => kind === 1 && flag === 0x0004);
    const held = steps.slice(down, up).filter(([kind]) => kind === 0);
    expect(held).toContainEqual([0, 100, 0, 0]);
    expect(held.at(-1)).toEqual([0, 100, 80, 0]);
    expect(steps.slice(up + 1).filter(([kind]) => kind === 1)).toEqual([]);
});

test("a pinch starts where a browser already takes two fingers for one, and stays on the screen", () => {
    const size = { width: 1920, height: 1080 };
    const apart = ([one, other]: ReturnType<typeof pinchPaths>, step: 0 | 1): number =>
        Math.hypot(one[step]!.x - other[step]!.x, one[step]!.y - other[step]!.y);
    const open = pinchPaths({ x: 960, y: 540 }, 2, size);
    expect(apart(open, 0)).toBeGreaterThan(125 + 30);
    expect(apart(open, 1) / (apart(open, 0) * 1.2)).toBeCloseTo(2);
    const close = pinchPaths({ x: 960, y: 540 }, 0.5, size);
    expect(apart(close, 0)).toBeGreaterThan(apart(close, 1));
    // At the left edge there is room only up and down.
    const edge = pinchPaths({ x: 20, y: 540 }, 2, size).flat();
    expect(edge.every(({ x }) => x === 20)).toBe(true);
    expect(edge.every(({ y }) => y >= 0 && y < size.height)).toBe(true);
    expect(() => pinchPaths({ x: 5, y: 5 }, 2, size)).toThrow("no room on the screen");
});
