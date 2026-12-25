import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { RATE_LIMIT_PATIENCE_MS } from "../../decorators/vendor-errors.js";
import { limitWait, limitWaitOptions } from "./limit-wait.js";

/* The hand-overs themselves run through a turn (codex-agent.test.ts "a rate limit Codex waits out inside the turn"); here,
   what the allowance's reading may and may not do to the patience timer. */
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const inSeconds = (seconds: number): number => Date.now() / 1000 + seconds;

// A wait on a turn whose allowance reads as `capacity` answers, counting the stops it sends.
const waitOn = (capacity: () => Promise<FleetCapacity>) => {
    let stops = 0;
    const options = limitWaitOptions({ kind: "codex-endpoint", baseUrl: "http://127.0.0.1:8317", authToken: "local", allowance: { vendor: "openai", capacity } });
    const wait = limitWait(() => (stops += 1), options);
    return { wait, stops: () => stops };
};

test("a reset past patience hands the wait over once, naming the reopening that shows the allowance spent", async () => {
    const reopensAt = inSeconds(4 * 3600);
    const { wait, stops } = waitOn(async () => ({ kind: "spent", accounts: 1, reopensAt }));
    wait.retrying();
    await advanceTimersByTimeAsync(0);
    expect([wait.handedOver(), wait.reopensAt(), stops()]).toEqual([true, reopensAt, 1]);
    // The patience timer is gone with it: no second stop.
    await advanceTimersByTimeAsync(RATE_LIMIT_PATIENCE_MS);
    expect(stops()).toBe(1);
});

test.each<[string, () => Promise<FleetCapacity>]>([
    ["reopens inside patience", async () => ({ kind: "spent", accounts: 1, reopensAt: inSeconds(30) })],
    ["still has an account to serve", async () => ({ kind: "serving", serving: 1, accounts: 2 })],
    ["names no instant", async () => ({ kind: "spent", accounts: 1 })],
    ["cannot be read", () => Promise.reject(new Error("translator unreachable"))],
])("an allowance that %s leaves the wait to the patience timer, which names nothing spent", async (_what, capacity) => {
    const { wait, stops } = waitOn(capacity);
    wait.retrying();
    await advanceTimersByTimeAsync(RATE_LIMIT_PATIENCE_MS - 1);
    expect(wait.handedOver()).toBe(false);
    await advanceTimersByTimeAsync(1);
    expect([wait.handedOver(), wait.reopensAt(), stops()]).toEqual([true, undefined, 1]);
});

test("a wait the provider answered while the reopening was being read is not handed over", async () => {
    const { promise, resolve } = Promise.withResolvers<FleetCapacity>();
    const { wait, stops } = waitOn(() => promise);
    wait.retrying();
    wait.answered();
    resolve({ kind: "spent", accounts: 1, reopensAt: inSeconds(4 * 3600) });
    await advanceTimersByTimeAsync(RATE_LIMIT_PATIENCE_MS);
    expect([wait.handedOver(), stops()]).toEqual([false, 0]);
});
