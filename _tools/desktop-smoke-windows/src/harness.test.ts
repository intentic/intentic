import { createHarness } from "./harness.js";

// Time only moves when the loop sleeps, so no poll here costs a real second.
const collected = () => {
    const out: string[] = [];
    let clock = 0;
    const write = (line: string): void => void out.push(line);
    const harness = createHarness({ write, writeError: write, now: () => clock, sleep: async (ms) => void (clock += ms) });
    return { harness, out };
};

test("an assertion passes the moment its probe holds, a zero-second one on its only attempt", async () => {
    const { harness, out } = collected();
    let attempts = 0;
    expect(await harness.untilTrue(10, `it settles`, () => (attempts += 1) >= 3)).toBe(true);
    expect(attempts).toBe(3);
    expect(await harness.untilTrue(0, `it is true`, () => true)).toBe(true);
    expect([harness.report(`the tier`), out]).toEqual([0, [`  ok   it settles`, `  ok   it is true`, `\n==> the tier`]]);
});

test("one that never holds fails at its deadline without stopping the run, naming the probe's last throw", async () => {
    const { harness, out } = collected();
    expect(await harness.untilTrue(2, `the window opened`, () => false)).toBe(false);
    const broken = await harness.untilTrue(1, `docker answers`, () => {
        throw new Error(`ENOENT`);
    });
    expect(broken).toBe(false);
    harness.pass(`the rest`);
    expect(harness.report(`the tier`)).toBe(1);
    expect(out).toEqual([
        `  FAIL the window opened (waited 2s)`,
        `  FAIL docker answers (waited 1s)`,
        `       the probe last threw: ENOENT`,
        `  ok   the rest`,
        `\n==> the tier: 2 failed assertion(s)`,
    ]);
});
