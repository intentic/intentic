import { oneMoreAfter, whileHolds } from "./while-holds.js";

test("a burst of calls while one runs is one more run after it, which every caller in the burst waits for", async () => {
    let runs = 0;
    const gates: Array<() => void> = [];
    const task = oneMoreAfter(async () => {
        runs += 1;
        await new Promise<void>((resolve) => gates.push(resolve));
    });
    const first = task();
    const burst = [task(), task(), task()];
    expect(runs).toBe(1);
    gates.shift()?.();
    await first;
    await Promise.resolve();
    expect(runs).toBe(2);
    gates.shift()?.();
    await Promise.all(burst);
    expect(runs).toBe(2);
});

test("what runs starts when the answer turns true, stops when it turns false, and a failed answer changes nothing", async () => {
    // The answer the gate reads: held, not held, or one it could not read.
    type Answer = { holds: boolean | Error };
    const state: Answer = { holds: false };
    const seen: string[] = [];
    const gate = whileHolds(
        () => {
            if (state.holds instanceof Error) {
                throw state.holds;
            }
            return state.holds;
        },
        () => {
            seen.push("start");
            return () => seen.push("stop");
        },
        (error) => seen.push(`failed: ${error.message}`),
    );
    await gate.recheck();
    state.holds = true;
    await gate.recheck();
    await gate.recheck();
    state.holds = new Error("unreadable");
    await gate.recheck();
    state.holds = false;
    await gate.recheck();
    state.holds = true;
    await gate.recheck();
    gate.stop();
    await gate.recheck();
    expect(seen).toEqual(["start", "failed: unreadable", "stop", "start", "stop"]);
});
