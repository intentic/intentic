import { CATCH_UP_MAX, type CatchUp, catchUp } from "./catch-up.js";

// A batch of ids told to a listener, with what was saved along the way.
const batch = (found: readonly string[], over: Partial<CatchUp<string>> = {}) => {
    const told: string[] = [];
    const saved: (readonly string[])[] = [];
    const skipped: number[] = [];
    const options: CatchUp<string> = {
        found,
        idOf: (id) => id,
        told: [],
        tell: async (id) => {
            told.push(id);
        },
        save: async (ids) => {
            saved.push(ids);
        },
        onSkipped: (count) => skipped.push(count),
        running: () => true,
        ...over,
    };
    return { told, saved, skipped, run: () => catchUp(options) };
};

test("each new item is told once, oldest first, and saved as it goes", async () => {
    const { told, saved, run } = batch(["a", "b", "a", "c"], { told: ["b"] });
    expect(await run()).toBe(true);
    expect(told).toEqual(["a", "c"]);
    expect(saved).toEqual([
        ["b", "a"],
        ["b", "a", "c"],
    ]);
});

test("a failure keeps what was told, so the next pass tells the rest and nothing twice", async () => {
    let failing = true;
    const heard: string[] = [];
    const tell = async (id: string): Promise<void> => {
        if (id === "b" && failing) {
            throw new Error("not now");
        }
        heard.push(id);
    };
    const first = batch(["a", "b", "c"], { tell });
    await expect(first.run()).rejects.toThrow("not now");
    failing = false;
    const second = batch(["a", "b", "c", "d"], { tell, told: first.saved.at(-1) ?? [] });
    expect(await second.run()).toBe(true);
    expect(heard).toEqual(["a", "b", "c", "d"]);
});

test("after a long pause only the newest are told, and the skipped ones never come back", async () => {
    const many = Array.from({ length: CATCH_UP_MAX + 3 }, (_, index) => `m${index}`);
    const { told, saved, skipped, run } = batch(many);
    expect(await run()).toBe(true);
    expect(skipped).toEqual([3]);
    expect(told).toHaveLength(CATCH_UP_MAX);
    expect(told[0]).toBe("m3");
    expect(saved[0]).toEqual(["m0", "m1", "m2"]);
});

test("a stopped watcher leaves the rest untold, and says the batch is not done", async () => {
    const told: string[] = [];
    const { run } = batch(["a", "b"], {
        tell: async (id) => {
            told.push(id);
        },
        running: () => told.length === 0,
    });
    expect(await run()).toBe(false);
    expect(told).toEqual(["a"]);
});
