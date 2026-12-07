import { activityCell } from "../../../seams/gates/activity.js";
import { ioPoolState, startIoPoolProbe } from "./io-pool-probe.js";

const quiet = { warn: () => undefined, info: () => undefined };

test("a first stat answered is a pool answering, read back as /health reads it", () => {
    const pending: (() => void)[] = [];
    const probe = startIoPoolProbe(quiet, { probe: (done) => void pending.push(done), now: () => 0, everyMs: 86_400_000 });
    expect(pending).toHaveLength(1);
    expect(probe.state()).toEqual({ state: "answering", stalls: 0 });
    pending.shift()?.();
    expect(probe.state()).toEqual({ state: "answering", lastMs: 0, stalls: 0 });
    expect(ioPoolState()).toEqual(probe.state());
    probe.stop();
});

// A pool whose answers the test hands back by hand, on a clock it moves by hand.
test("only one stat is ever in flight, however long the pool holds it", async () => {
    let clock = 0;
    const pending: (() => void)[] = [];
    const warned: unknown[] = [];
    const told: unknown[] = [];
    const probe = startIoPoolProbe(
        { warn: (fields: unknown) => void warned.push(fields), info: (fields: unknown) => void told.push(fields) },
        { probe: (done) => void pending.push(done), now: () => clock, everyMs: 5, stalledAfterMs: 1_000 },
    );
    pending.shift()?.();
    // The timer sends the next stat; it hangs.
    await Bun.sleep(20);
    expect(pending).toHaveLength(1);
    clock += 999;
    await Bun.sleep(20);
    expect(probe.state().state).toBe("answering");
    clock += 1;
    await Bun.sleep(20);
    // Many ticks later, still the one stat, and the stall said once.
    expect(pending).toHaveLength(1);
    expect(probe.state()).toMatchObject({ state: "stalled", pendingMs: 1_000, stalls: 1 });
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({ ioPool: { pendingMs: 1_000, stalls: 1 } });

    clock += 4_000;
    pending.shift()?.();
    expect(told).toEqual([{ ioPool: { tookMs: 5_000, stalls: 1 } }]);
    expect(probe.state()).toEqual({ state: "answering", lastMs: 5_000, stalls: 1 });
    probe.stop();
    expect(ioPoolState()).toBeUndefined();
});

// 2026-12-07: the probe runs while the pool can be held (work, an editor, a network share), not on an idle daemon.
describe("following an activity", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("rests while the activity does not hold, and looks at once when it begins", () => {
        const busy = activityCell();
        let sent = 0;
        const answer = (done: () => void): void => {
            sent += 1;
            done();
        };
        const probe = startIoPoolProbe(quiet, { probe: answer, now: () => Date.now(), everyMs: 10_000 });
        probe.follow(busy);
        const atRest = sent;
        jest.advanceTimersByTime(60 * 60_000);
        expect(sent).toBe(atRest);
        busy.set(true);
        expect(sent).toBe(atRest + 1);
        jest.advanceTimersByTime(60_000);
        expect(sent).toBe(atRest + 7);
        busy.set(false);
        jest.advanceTimersByTime(60_000);
        expect(sent).toBe(atRest + 7);
        probe.stop();
    });

    test("a read while it rests is as fresh as the timer kept it, and says the stall the timer would have", () => {
        const pending: (() => void)[] = [];
        const warned: unknown[] = [];
        let clock = 0;
        const probe = startIoPoolProbe(
            { warn: (fields: unknown) => void warned.push(fields), info: () => undefined },
            { probe: (done) => void pending.push(done), now: () => clock, everyMs: 10_000, stalledAfterMs: 5_000 },
        );
        pending.shift()?.();
        probe.follow(activityCell());
        // Within the period, the last answer stands and no stat is sent.
        clock += 9_000;
        expect(probe.state()).toEqual({ state: "answering", lastMs: 0, stalls: 0 });
        expect(pending).toHaveLength(0);
        // Past it, the read sends one; a pool that holds it is said stalled by the read that finds it.
        clock += 1_000;
        expect(probe.state().state).toBe("answering");
        expect(pending).toHaveLength(1);
        clock += 5_000;
        expect(probe.state()).toMatchObject({ state: "stalled", pendingMs: 5_000, stalls: 1 });
        expect(warned).toHaveLength(1);
        // Never a second stat while the first is held.
        clock += 60_000;
        probe.state();
        expect([pending.length, warned.length]).toEqual([1, 1]);
        probe.stop();
    });
});
