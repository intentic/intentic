import { type Pair, reach, compare } from "./stats.js";

// The table every book of statistics ends with.
test.each([
    [0.95, 1, 12.706],
    [0.95, 2, 4.303],
    [0.95, 5, 2.571],
    [0.95, 10, 2.228],
    [0.99, 7, 3.499],
    [0.99, 30, 2.75],
    [0.6, 9, 0.883],
])("%d of Student's distribution on %i degrees lies within %d", (part, degrees, t) => {
    expect(reach(part, degrees)).toBeCloseTo(t, 3);
});

/** Always the same numbers between 0 and 1 (Park and Miller), for a run by chance must not fail by it. */
const chance = (seed: number): (() => number) => {
    let last = seed;
    return () => (last = (last * 48_271) % 2_147_483_647) / 2_147_483_647;
};

/** A run on a computer that itself grows slower by half meanwhile and is now and then held up, with B slower by `slower`. */
const measured = (random: () => number, rounds: number, slower: number): Pair[] =>
    Array.from({ length: rounds }, (_, round) => {
        const time = (more: number): number =>
            100 * (1 + (0.5 * round) / rounds) * (1 + more) * (1 + 0.04 * (random() - 0.5)) * (random() < 0.1 ? 1.05 : 1);
        return { a: time(0), b: time(slower) };
    });

test("the interval is that of the mean of the ratios' logarithms", () => {
    const { change, low, high, a, b, verdict } = compare(
        [
            { a: 100, b: 110 },
            { a: 200, b: 200 },
            { a: 400, b: 484 },
        ],
        "more",
        1,
    );
    // Logarithms of 0.0953, 0 and 0.1906: a mean of 0.0953, and 4.303 of 0.0550 to each side.
    expect([change, low, high].map((part) => Math.round(part * 1000) / 1000)).toEqual([0.1, -0.132, 0.394]);
    expect([Math.round(a), Math.round(b)]).toEqual([200, 220]);
    expect(verdict).toBe("no difference seen");
});

test("a side against itself comes out as no difference, nineteen times in twenty for all figures together", () => {
    const random = chance(1);
    let runs = 0;
    for (let run = 0; run < 1000; run += 1) {
        const figures = Array.from({ length: 5 }, () => compare(measured(random, 12, 0), "more", 5));
        runs += figures.every(({ verdict }) => verdict === "no difference seen") ? 1 : 0;
    }
    expect(runs).toBeGreaterThan(940);
});

test("a known slowdown comes out as slower, and turned round as faster", () => {
    const pairs = measured(chance(2), 12, 0.05);
    const found = compare(pairs, "more", 5);
    expect(found.verdict).toBe("slower");
    expect(found.low).toBeLessThan(0.05);
    expect(found.high).toBeGreaterThan(0.05);
    // A score is less where a time is more.
    expect(
        compare(
            pairs.map(({ a, b }) => ({ a: 1 / a, b: 1 / b })),
            "less",
            5,
        ).change,
    ).toBeCloseTo(found.change, 10);
    expect(
        compare(
            pairs.map(({ a, b }) => ({ a: b, b: a })),
            "more",
            5,
        ).verdict,
    ).toBe("faster");
});

test("a slowdown as large as it says it can find is found four times in five", () => {
    const random = chance(3);
    const typical = Array.from({ length: 400 }, () => compare(measured(random, 12, 0), "more", 5).findable).toSorted((a, b) => a - b)[200] ?? 0;
    const found = Array.from({ length: 1000 }, () => compare(measured(random, 12, typical), "more", 5)).filter(({ verdict }) => verdict === "slower");
    expect(found.length / 1000).toBeGreaterThan(0.72);
    expect(found.length / 1000).toBeLessThan(0.88);
});

test("one round is no answer", () => {
    expect(() => compare([{ a: 1, b: 1 }], "more", 1)).toThrow("one round");
});
