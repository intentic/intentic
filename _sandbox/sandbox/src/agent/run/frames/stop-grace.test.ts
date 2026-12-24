import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { endedAfterStop } from "./stop-grace.js";

const GRACE_MS = 1_000;

afterEach(() => {
    jest.useRealTimers();
});

// A runtime that says one word, then ends its own way once told of the stop, or never.
async function* runtime(signal: AbortSignal, obeys: boolean): AsyncGenerator<string> {
    yield "a";
    await new Promise((resolve) => obeys && signal.addEventListener("abort", resolve, { once: true }));
    yield "wound down";
}

test.each([
    // The shape a killed OpenCode server left a stopped Gemini turn in: a read that never answers.
    ["is wedged is walked away from once the grace runs out", false, ["a"], 1],
    ["winds down within the grace ends on its own", true, ["a", "wound down"], 0],
])("a stopped turn whose runtime %s", async (_case, obeys, seen, walkedAway) => {
    jest.useFakeTimers();
    const controller = new AbortController();
    let abandoned = 0;
    let done = false;
    const reading = Array.fromAsync(endedAfterStop(runtime(controller.signal, obeys), controller.signal, () => (abandoned += 1), GRACE_MS)).finally(() => (done = true));
    // Never stopped, it is waited on for as long as it runs.
    await advanceTimersByTimeAsync(GRACE_MS * 100);
    expect(done).toBe(false);
    controller.abort();
    await advanceTimersByTimeAsync(GRACE_MS);
    expect(await reading).toStrictEqual(seen);
    expect(abandoned).toBe(walkedAway);
});

test("a consumer leaving early returns the runtime's stream, as a for-await would", async () => {
    let returned = false;
    async function* source(): AsyncGenerator<string> {
        try {
            yield "a";
            yield "b";
        } finally {
            returned = true;
        }
    }
    for await (const frame of endedAfterStop(source(), undefined, () => {})) {
        void frame;
        break;
    }
    expect(returned).toBe(true);
});

// Every read used to race one promise of the grace, pending for as long as nobody stops the turn: each race left a
// reaction on it, and every frame of the turn stayed reachable until the turn ended.
test("a long turn that is never stopped keeps none of the frames already passed on", async () => {
    const reads = 400;
    const passed: WeakRef<object>[] = [];
    const { promise: endTurn, resolve: ending } = Promise.withResolvers<void>();
    async function* turn(): AsyncGenerator<{ readonly payload: number[] }> {
        for (let read = 0; read < reads; read += 1) {
            const frame = { payload: Array.from({ length: 1_000 }, () => read) };
            passed.push(new WeakRef(frame));
            yield frame;
        }
        await endTurn;
    }
    const frames = endedAfterStop(turn(), new AbortController().signal, () => {});
    for (let read = 0; read < reads; read += 1) {
        await frames.next();
    }
    // The turn is still open: the stream waits on its next read.
    const last = frames.next();
    for (let round = 0; round < 2; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        Bun.gc(true);
    }
    expect(passed.filter((frame) => frame.deref() !== undefined).length).toBeLessThan(reads / 10);
    ending();
    await last;
});
