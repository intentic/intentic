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
const WINDOW = { silenceMs: 50, said };
const running: AgentEvent = { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" };
const finished: AgentEvent = { kind: "tool_call_update", id: "t1", status: "completed" };

test("a loop silent past the window with nothing open is stopped, and the turn ends on the watchdog's frame", async () => {
    // A hang bound: unguarded, the loop sits silent for a minute.
    const events = await collect(stallGuarded({ signal: new AbortController().signal }, loop([{ kind: "delta", text: "hi" }], 60_000, []), WINDOW));
    expect(events).toEqual([
        { kind: "delta", text: "hi" },
        { kind: "error", code: "provider-outage", message: expect.stringContaining("silence limit"), own: true },
        { kind: "done" },
    ]);
});

test("a tool call still running holds the clock however long it takes", async () => {
    const events = await collect(stallGuarded({ signal: new AbortController().signal }, loop([running], 300, [finished]), WINDOW));
    expect(events.some((event) => event.kind === "error")).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "done" });
});

test("a card open on a person holds the clock until it is resolved", async () => {
    const question: AgentEvent = { kind: "question", requestId: "q1", questions: [] };
    const events = await collect(stallGuarded({ signal: new AbortController().signal }, loop([question], 300, [{ kind: "resolved", requestId: "q1" }]), WINDOW));
    expect(events.some((event) => event.kind === "error")).toBe(false);
});

test("silence after the tool finished is a stall again", async () => {
    const events = await collect(stallGuarded({ signal: new AbortController().signal }, loop([running, finished], 60_000, []), WINDOW));
    expect(events.filter((event) => event.kind === "error")).toEqual([expect.objectContaining({ code: "provider-outage" })]);
});

test("a person's stop passes through as the loop says it, with no stall said", async () => {
    const stop = new AbortController();
    const turn = collect(stallGuarded({ signal: stop.signal }, loop([], 60_000, []), { silenceMs: 60_000, said }));
    setTimeout(() => stop.abort(), 20);
    expect(await turn).toEqual([{ kind: "error", message: "Claude Code process aborted by user" }, { kind: "done" }]);
});

// 2026-12-07: a held clock looked again every window for as long as the card stayed open. It sets no timer now, and the
// answer is what starts the silence window again, in full.
test("a card open for hours sets no timer, and silence after its answer is a stall a whole window later", async () => {
    jest.useFakeTimers();
    try {
        const question: AgentEvent = { kind: "question", requestId: "q1", questions: [] };
        const answered = Promise.withResolvers<void>();
        const run = async function* (request: { readonly signal: AbortSignal }): AsyncGenerator<AgentEvent> {
            yield question;
            await answered.promise;
            yield { kind: "resolved", requestId: "q1" };
            await new Promise<void>((resolve) => {
                request.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            yield { kind: "error", message: "Claude Code process aborted by user" };
            yield { kind: "done" };
        };
        let ended = false;
        const events = collect(stallGuarded({ signal: new AbortController().signal }, run, { silenceMs: 60_000, said })).then((seen) => {
            ended = true;
            return seen;
        });

        await advanceTimersByTimeAsync(3 * 3_600_000);
        expect(jest.getTimerCount()).toBe(0);

        answered.resolve();
        await advanceTimersByTimeAsync(59_999);
        expect(ended).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await events).toEqual([
            question,
            { kind: "resolved", requestId: "q1" },
            { kind: "error", code: "provider-outage", message: expect.stringContaining("silence limit"), own: true },
            { kind: "done" },
        ]);
        // A turn over leaves nothing set behind it.
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});

// 2026-12-22 00:27:46: the daemon came out of a 184 s stall on a machine out of memory, and stopped two turns in the same
// millisecond for a silence it had not been there to hear, their frames unread in the pipe.
test("time the daemon itself stood still is no silence of the loop's", async () => {
    jest.useFakeTimers();
    try {
        const TICK_MS = 500;
        const signal = new AbortController().signal;
        const events = collect(stallGuarded({ signal }, loop([{ kind: "delta", text: "hi" }], 150_000, [{ kind: "delta", text: "still here" }]), { silenceMs: 60_000, said }));
        await advanceTimersByTimeAsync(30_000);
        loopTicked(TICK_MS);
        // Frozen for two minutes: every timer due meanwhile fires on waking, the guard's own before the watchdog's tick.
        await advanceTimersByTimeAsync(120_000 + TICK_MS);
        loopTicked(TICK_MS);
        await advanceTimersByTimeAsync(TICK_MS);
        expect(await events).toEqual([{ kind: "delta", text: "hi" }, { kind: "delta", text: "still here" }, { kind: "done" }]);

        // Listening again, a silence is one: the whole window of it, counted from the last frame.
        const quiet = collect(stallGuarded({ signal }, loop([], 600_000, []), { silenceMs: 60_000, said }));
        for (let at = 0; at < 60_000; at += TICK_MS) {
            loopTicked(TICK_MS);
            await advanceTimersByTimeAsync(TICK_MS);
        }
        expect((await quiet).find((event) => event.kind === "error")).toMatchObject({ code: "provider-outage" });
    } finally {
        loopTicked(undefined);
        jest.useRealTimers();
    }
});

describe("a model server on the owner's own hardware", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    // Eighteen minutes reading a prompt before the first word: past the fifteen a cloud turn's guard allows.
    const SLOW_FIRST_TOKEN_MS = 18 * 60_000;
    const answer: AgentEvent = { kind: "delta", text: "hi" };

    test("is waited for through a prefill a cloud turn's guard would have ended as an outage", async () => {
        jest.useFakeTimers();
        const signal = new AbortController().signal;
        const local = collect(stallGuarded({ signal }, loop([], SLOW_FIRST_TOKEN_MS, [answer]), { local: true, said }));
        const cloud = collect(stallGuarded({ signal }, loop([], SLOW_FIRST_TOKEN_MS, [answer]), { said }));
        await advanceTimersByTimeAsync(SLOW_FIRST_TOKEN_MS + 1_000);
        expect(await local).toEqual([answer, { kind: "done" }]);
        expect((await cloud).find((event) => event.kind === "error")).toMatchObject({ code: "provider-outage" });
    });

    test("silent past the local window is stopped, uncoded, so nothing re-runs it into the same wait", async () => {
        jest.useFakeTimers();
        const events = collect(
            stallGuarded({ signal: new AbortController().signal }, loop([], 2 * LOCAL_SILENCE_MS, [answer]), { local: true, said }),
        );
        await advanceTimersByTimeAsync(LOCAL_SILENCE_MS + 2_000);
        const failure = (await events).find((event) => event.kind === "error");
        expect(failure).toMatchObject({ own: true, message: expect.stringContaining("own hardware") });
        expect(failure).not.toHaveProperty("code");
    });

    test("that refuses the connection fails at once, in the loop's own words and code", async () => {
        const refused: AgentEvent = { kind: "error", code: "provider-outage", message: "connect ECONNREFUSED 127.0.0.1:8080" };
        const events = await collect(stallGuarded({ signal: new AbortController().signal }, loop([refused], 0, []), { local: true, said }));
        expect(events).toEqual([refused, { kind: "done" }]);
    });
});
