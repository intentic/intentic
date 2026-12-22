import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { idleCloser } from "./idle-closer.js";

const IDLE = 30 * 60_000;
const START = 1_800_000_000_000;

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
});
afterEach(() => {
    jest.useRealTimers();
});

const holding = (refuses: readonly string[] = []) => {
    const open = new Map<string, { touched: number }>();
    const dropped: string[] = [];
    const arm = idleCloser(open, IDLE, async (id) => {
        open.delete(id);
        dropped.push(id);
        return refuses.includes(id) ? await Promise.reject(new Error("busy")) : await Promise.resolve();
    });
    const add = (id: string): void => {
        open.set(id, { touched: Date.now() });
        arm();
    };
    return { open, dropped, add };
};

test("the last one opened is dropped once left idle, with nothing else coming to look", async () => {
    const { dropped, add } = holding();
    add("only");
    await advanceTimersByTimeAsync(IDLE - 1000);
    expect(dropped).toEqual([]);
    await advanceTimersByTimeAsync(2000);
    expect(dropped).toEqual(["only"]);
    // Nothing is open, so nothing is timed.
    expect(jest.getTimerCount()).toBe(0);
});

test("one in use stays for as long as it is, each goes in its own time, and one that will not go holds up no other", async () => {
    const { open, dropped, add } = holding(["stuck"]);
    add("stuck");
    add("used");
    await advanceTimersByTimeAsync(IDLE / 2);
    add("later");
    open.get("used")!.touched = Date.now() + IDLE / 4;
    expect(jest.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(IDLE / 2 + 10);
    expect(dropped).toEqual(["stuck"]);
    await advanceTimersByTimeAsync(IDLE / 2);
    expect(dropped).toEqual(["stuck", "later"]);
    await advanceTimersByTimeAsync(IDLE / 4 + 10);
    expect(dropped).toEqual(["stuck", "later", "used"]);
});
