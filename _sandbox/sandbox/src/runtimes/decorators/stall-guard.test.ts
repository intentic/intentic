import { sleep } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { LOCAL_SILENCE_MS } from "../../agent/run/decide/turn-timeouts.js";
import { loopTicked } from "../../system/resources/loop/loop-deaf.js";
import { stallGuarded } from "./stall-guard.js";

// A loop that shows `before`, then sends nothing until it is stopped or `quietMs` passes, then shows `after`. Stopped,
// it says so the way a vendor loop does: an error of its own, then done.
const loop =
    (before: readonly AgentEvent[], quietMs: number, after: readonly AgentEvent[]) =>
    async function* (request: { readonly signal: AbortSignal }): AsyncGenerator<AgentEvent> {
        yield* before;
        await sleep(quietMs, { signal: request.signal }).catch(() => undefined);
        if (request.signal.aborted) {
            yield { kind: "error", message: "Claude Code process aborted by user" };
            yield { kind: "done" };
            return;
        }
        yield* after;
        yield { kind: "done" };
    };

const collect = async (events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const seen: AgentEvent[] = [];
    for await (const event of events) {
        seen.push(event);
    }
    return seen;
};

const said = (why: string): string => `The loop stopped responding: ${why}.`;
const MINUTE = 60_000;
const guarded = (run: ReturnType<typeof loop>, options: { readonly silenceMs?: number; readonly local?: boolean } = { silenceMs: MINUTE }, signal = new AbortController().signal) =>
    collect(stallGuarded({ signal }, run, { ...options, said }));
const running: AgentEvent = { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" };
const finished: AgentEvent = { kind: "tool_call_update", id: "t1", status: "completed" };
const question: AgentEvent = { kind: "question", requestId: "q1", questions: [] };
const answered: AgentEvent = { kind: "resolved", requestId: "q1" };
const stall: AgentEvent = { kind: "error", code: "provider-outage", message: expect.stringContaining("silence limit") as string, own: true };

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    loopTicked(undefined);
    jest.useRealTimers();
});

test("a loop silent past the window with nothing open is stopped, and the turn ends on the watchdog's frame", async () => {
    const events = guarded(loop([running, finished], 10 * MINUTE, []));
    await advanceTimersByTimeAsync(MINUTE);
    expect(await events).toEqual([running, finished, stall, { kind: "done" }]);
    // A turn over leaves nothing set behind it.
    expect(jest.getTimerCount()).toBe(0);
});

// 2026-12-07: a held clock looked again every window for as long as the card stayed open.
test.each([
    ["a tool call still running", running, finished],
    ["a card open on a person", question, answered],
])("%s holds the clock for hours with no timer of its own, and the silence after it is a stall a whole window later", async (_what, open, close) => {
    const over = Promise.withResolvers<void>();
    const run = async function* (request: { readonly signal: AbortSignal }): AsyncGenerator<AgentEvent> {
        yield open;
        await over.promise;
        yield* loop([close], 10 * MINUTE, [])(request);
    };
    let ended = false;
    const events = guarded(run).finally(() => {
        ended = true;
    });
    await advanceTimersByTimeAsync(3 * 60 * MINUTE);
    expect(jest.getTimerCount()).toBe(0);
    over.resolve();
    await advanceTimersByTimeAsync(MINUTE - 1);
    expect(ended).toBe(false);
    await advanceTimersByTimeAsync(1);
    expect(await events).toEqual([open, close, stall, { kind: "done" }]);
});

test("a person's stop passes through as the loop says it, with no stall said", async () => {
    const stop = new AbortController();
    const events = guarded(loop([], 10 * MINUTE, []), { silenceMs: MINUTE }, stop.signal);
    await advanceTimersByTimeAsync(20);
    stop.abort();
    expect(await events).toEqual([{ kind: "error", message: "Claude Code process aborted by user" }, { kind: "done" }]);
});

// 2026-12-22 00:27:46: the daemon came out of a 184 s stall on a machine out of memory, and stopped two turns in the same
// millisecond for a silence it had not been there to hear, their frames unread in the pipe.
test("time the daemon itself stood still is no silence of the loop's", async () => {
    const TICK_MS = 500;
    const events = guarded(loop([], 150_000, [{ kind: "delta", text: "still here" }]));
    await advanceTimersByTimeAsync(30_000);
    loopTicked(TICK_MS);
    // Frozen for two minutes: every timer due meanwhile fires on waking, the guard's own before the watchdog's tick.
    await advanceTimersByTimeAsync(120_000 + TICK_MS);
    loopTicked(TICK_MS);
    await advanceTimersByTimeAsync(TICK_MS);
    expect(await events).toEqual([{ kind: "delta", text: "still here" }, { kind: "done" }]);
});

test("a model server on the owner's own hardware is waited for through a prefill that ends a cloud turn, and its own stall is uncoded", async () => {
    // Eighteen minutes reading a prompt before the first word: past the fifteen a cloud turn's guard allows.
    const slow = loop([], 18 * MINUTE, [{ kind: "delta", text: "hi" }]);
    const [local, cloud] = [guarded(slow, { local: true }), guarded(slow, {})];
    await advanceTimersByTimeAsync(18 * MINUTE + 1_000);
    expect(await local).toEqual([{ kind: "delta", text: "hi" }, { kind: "done" }]);
    expect(await cloud).toContainEqual(stall);

    const hung = guarded(loop([], 2 * LOCAL_SILENCE_MS, []), { local: true });
    await advanceTimersByTimeAsync(LOCAL_SILENCE_MS + 1_000);
    const failure = (await hung).find((event) => event.kind === "error");
    expect(failure).toMatchObject({ own: true });
    // Nothing re-runs it into the same wait.
    expect(failure).not.toHaveProperty("code");
});
