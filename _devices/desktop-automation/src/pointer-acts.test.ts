import { alongPath, carryOut, clickActs, dragActs, lettingGo, type PointerAct, restsHolding, scrollActs, withoutDrop } from "./pointer-acts.js";

/* The steps of each thing a mouse is used for, which every backend carries out as they stand. */

const AT = { x: 100, y: 50 };
const FAR = { x: 300, y: 50 };

const kinds = (acts: readonly PointerAct[]): string => acts.map((act) => act[0]).join(" ");
const places = (acts: readonly PointerAct[]) => acts.flatMap((act) => (act[0] === "move" ? [act[1]] : []));

test("keys go down once the pointer is there and come up last of all, newest first, each once", () => {
    expect(clickActs(AT, "left", { holding: ["ctrl", "shift", "ctrl"] })).toEqual([
        ["move", AT],
        ["key", "ctrl", "down"],
        ["key", "shift", "down"],
        ["press", "left"],
        ["release", "left"],
        ["key", "shift", "up"],
        ["key", "ctrl", "up"],
    ]);
    expect(scrollActs(AT, "down", 0.2, ["ctrl"])).toEqual([
        ["move", AT],
        ["key", "ctrl", "down"],
        ["scroll", "down", 0.2],
        ["key", "ctrl", "up"],
    ]);
});

test("several clicks are parted where a desktop needs it, and a button rests while it is down", () => {
    expect(kinds(clickActs(AT, "left", { times: 3 }, 40))).toBe("move press release rest press release rest press release");
    expect(kinds(clickActs(AT, "left", { times: 2 }))).toBe("move press release press release");
    expect(clickActs(AT, "right", { holdMs: 800 }).slice(1)).toEqual([
        ["press", "right"],
        ["rest", 800],
        ["release", "right"],
    ]);
});

test("a drag starts with two short moves, goes through its places in order, and ends with a drop over the last", () => {
    const acts = dragActs([AT, FAR, { x: 300, y: 250 }], { holdMs: 500 });
    expect(kinds(acts.slice(0, 2))).toBe("move press");
    const [start, first, second, ...rest] = places(acts);
    expect([start, first, second]).toEqual([AT, { x: 106, y: 50 }, { x: 112, y: 50 }]);
    expect(rest).toContainEqual(FAR);
    expect(rest.at(-1)).toEqual({ x: 300, y: 250 });
    expect(acts.slice(-2)).toEqual([
        ["rest", 500],
        ["drop", "left"],
    ]);
});

test("a drag shorter than those two moves goes no further than asked", () => {
    expect(places(dragActs([AT, { x: 104, y: 50 }])).every(({ x }) => x <= 104)).toBe(true);
    expect(places(dragActs([AT, AT])).every(({ x, y }) => x === 100 && y === 50)).toBe(true);
    expect(() => dragActs([AT])).toThrow("a place to end");
});

test("where nothing tells of a drop, the pointer moves to and fro over the place for a while, and lets go on it", () => {
    const acts = withoutDrop(dragActs([AT, FAR]));
    expect(acts.some((act) => act[0] === "drop")).toBe(false);
    expect(acts.at(-1)).toEqual(["release", "left"]);
    expect(places(acts).at(-1)).toEqual(FAR);
    expect(places(acts).slice(-3)).toEqual([FAR, { x: 299, y: 50 }, FAR]);
    // At the left edge there is nothing further left to move to.
    expect(
        places(
            withoutDrop([
                ["move", { x: 0, y: 9 }],
                ["press", "left"],
                ["drop", "left"],
            ]),
        ).every(({ x }) => x >= 0),
    ).toBe(true);
});

test("what failed in the middle leaves no button and no key down, and says what failed", async () => {
    const done: string[] = [];
    const acts = dragActs([AT, FAR], { holding: ["shift"] });
    let moves = 0;
    const failing = carryOut(
        acts,
        async (act) => {
            moves += act[0] === "move" ? 1 : 0;
            if (moves === 4) {
                moves += 1;
                throw new Error("the desktop went away");
            }
            done.push(act.join(" "));
        },
        async () => undefined,
    );
    await expect(failing).rejects.toThrow("the desktop went away");
    expect(done.slice(-2)).toEqual(["release left", "key shift up"]);
    expect(lettingGo(acts)).toEqual([]);
});

test("a button or a key is down for a while in a drag, a long press and a parted click with a key, and in nothing else", () => {
    expect(
        [dragActs([AT, FAR]), clickActs(AT, "left", { holdMs: 9 }), clickActs(AT, "left", { times: 2, holding: ["ctrl"] }, 40)].map(restsHolding),
    ).toEqual([true, true, true]);
    expect(
        [clickActs(AT, "left", { times: 2 }, 40), clickActs(AT, "left", { holding: ["ctrl"] }), scrollActs(AT, "up", 3, ["ctrl"])].map(restsHolding),
    ).toEqual([false, false, false]);
});

test("a finger's way takes as long for each of its legs", () => {
    const path = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 10 },
    ];
    expect([0, 0.25, 0.5, 0.75, 1].map((part) => alongPath(path, part))).toEqual([path[0]!, { x: 50, y: 0 }, path[1]!, { x: 100, y: 5 }, path[2]!]);
    expect(alongPath([AT], 0.7)).toEqual(AT);
});
