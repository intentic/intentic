import { MAX_SCROLL_NOTCHES, perform } from "./actions.js";
import type { Desktop, Point, ScrollDirection } from "./types.js";
import type { Pointing } from "./view.js";

/* One agent action carried out on a desktop, through a desktop that records what it was asked. */

const scrolls: { at: Point; direction: ScrollDirection; amount: number }[] = [];
const asked: unknown[][] = [];
let dropped: false | undefined;
// SAFETY: these tests perform only what is written here, which reaches no other Desktop method.
const screen = {
    scroll: async (at: Point, direction: ScrollDirection, amount: number, holding?: readonly string[]) => {
        scrolls.push({ at, direction, amount });
        asked.push(["scroll", holding]);
    },
    click: async (...args: unknown[]) => void asked.push(["click", ...args]),
    drag: async (...args: unknown[]) => {
        asked.push(["drag", ...args]);
        return dropped;
    },
    touch: async (...args: unknown[]) => void asked.push(["touch", ...args]),
    pinch: async (...args: unknown[]) => void asked.push(["pinch", ...args]),
    type: async (text: string) => (text.includes("ż") ? "check that ż went in" : undefined),
    key: async () => undefined,
} as unknown as Desktop;
const pointing: Pointing = { point: async (at) => at, element: async () => ({ x: 0, y: 0 }) };

beforeEach(() => {
    scrolls.length = 0;
    asked.length = 0;
    dropped = undefined;
});

// xdotool is asked to click once per notch and is killed after 15 s; a model's 100000000 held the call that long and
// answered with an error about a missing browser pack.
test("a scroll is capped at a few dozen notches, however many the call asks for", async () => {
    await perform(screen, { action: "scroll", coordinate: [5, 6], direction: "down", amount: 100_000_000 }, pointing);
    expect(scrolls).toEqual([{ at: { x: 5, y: 6 }, direction: "down", amount: MAX_SCROLL_NOTCHES }]);
    expect(MAX_SCROLL_NOTCHES).toBeLessThanOrEqual(100);
});

test("an ordinary scroll is passed through, and the default is three notches", async () => {
    await perform(screen, { action: "scroll", coordinate: [1, 2], direction: "up", amount: 7 }, pointing);
    await perform(screen, { action: "scroll", coordinate: [1, 2] }, pointing);
    expect(scrolls.map((scroll) => scroll.amount)).toEqual([7, 3]);
});

test("a click says how often, with what held and for how long, and no longer than a few seconds", async () => {
    await perform(screen, { action: "triple_click", coordinate: [5, 6] }, pointing);
    await perform(screen, { action: "left_click", coordinate: [5, 6], holding: ["ctrl"], ms: 800 }, pointing);
    await perform(screen, { action: "right_click", coordinate: [5, 6], holding: [], ms: 9e9 }, pointing);
    expect(asked).toEqual([
        ["click", { x: 5, y: 6 }, "left", { times: 3 }],
        ["click", { x: 5, y: 6 }, "left", { holding: ["ctrl"], holdMs: 800 }],
        ["click", { x: 5, y: 6 }, "right", { holdMs: 4_000 }],
    ]);
    await expect(perform(screen, { action: "mouse_move", coordinate: [5, 6], holding: ["ctrl"] }, pointing)).rejects.toThrow('"holding" goes with a click');
});

test("a drag goes through the places it names, and says when nothing took what was dragged", async () => {
    const drag = { action: "left_click_drag", coordinate: [1, 2], via: [[3, 4], [5, 6]], to: [7, 8] } as const;
    expect(await perform(screen, drag, pointing)).toBeUndefined();
    expect(asked).toEqual([["drag", [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }, { x: 7, y: 8 }], {}]]);
    dropped = false;
    expect(await perform(screen, drag, pointing)).toContain("Nothing there took what was dragged");
    await expect(perform(screen, { action: "left_click_drag", coordinate: [1, 2] }, pointing)).rejects.toThrow('"to" must be [x, y]');
});

test("a tap, a swipe and a pinch take the time and the reach they are given", async () => {
    await perform(screen, { action: "tap", coordinate: [1, 2] }, pointing);
    await perform(screen, { action: "tap", coordinate: [1, 2], ms: 700 }, pointing);
    await perform(screen, { action: "swipe", coordinate: [1, 200], to: [1, 2] }, pointing);
    await perform(screen, { action: "pinch", coordinate: [1, 2], scale: 0.5 }, pointing);
    expect(asked).toEqual([
        ["touch", [{ x: 1, y: 2 }], 60],
        ["touch", [{ x: 1, y: 2 }], 700],
        ["touch", [{ x: 1, y: 200 }, { x: 1, y: 2 }], 250],
        ["pinch", { x: 1, y: 2 }, 0.5],
    ]);
    for (const scale of [undefined, 0, 99, Number.NaN]) {
        await expect(perform(screen, { action: "pinch", coordinate: [1, 2], scale }, pointing)).rejects.toThrow('"scale" says how far');
    }
});
