import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { withOwedSpend } from "./owed-spend.js";

const spend = (stream: string, inputTokens: number, outputTokens = 0): AgentEvent => ({ kind: "spend", stream, inputTokens, outputTokens, cacheReadTokens: 0, cacheCreationTokens: 0 });
const usage = (stream: string | undefined, inputTokens: number, outputTokens = 0): AgentEvent => ({
    kind: "usage",
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    ...(stream === undefined ? {} : { stream }),
});
const DONE: AgentEvent = { kind: "done" };

async function* said(frames: readonly AgentEvent[], failure?: Error): AsyncGenerator<AgentEvent> {
    yield* frames;
    if (failure !== undefined) {
        throw failure;
    }
}

test.each<[string, readonly AgentEvent[], readonly AgentEvent[]]>([
    ["a stream walked away from owes all it counted", [spend("a", 10, 2), spend("a", 30, 5)], [spend("a", 10, 2), spend("a", 30, 5), usage("a", 30, 5)]],
    ["one its usage frame accounted for owes nothing", [spend("a", 10), usage("a", 10), DONE], [spend("a", 10), usage("a", 10), DONE]],
    ["what it counted after its last usage frame is owed alone", [spend("a", 10), usage("a", 10), spend("a", 25)], [spend("a", 10), usage("a", 10), spend("a", 25), usage("a", 15)]],
    ["each stream owes its own, ahead of the end of the turn", [spend("a", 10), spend("b", 4), DONE], [spend("a", 10), spend("b", 4), usage("a", 10), usage("b", 4), DONE]],
    // A relayed turn's owed frame sums its streams and names none (settle/runner-spend.ts).
    ["a usage frame naming no stream accounts for every one before it", [spend("a", 10), spend("b", 4), usage(undefined, 14)], [spend("a", 10), spend("b", 4), usage(undefined, 14)]],
    ["a runtime that says no spend adds nothing", [usage(undefined, 7), DONE], [usage(undefined, 7), DONE]],
])("%s", async (_case, frames, passed) => {
    expect(await Array.fromAsync(withOwedSpend(said(frames)))).toEqual([...passed]);
});

test("a stream that throws owes what it counted before the throw goes on", async () => {
    const seen: AgentEvent[] = [];
    const failure = new Error("the runtime died");
    const reading = (async () => {
        for await (const frame of withOwedSpend(said([spend("a", 10)], failure))) {
            seen.push(frame);
        }
    })();
    await expect(reading).rejects.toThrow(failure);
    expect(seen).toEqual([spend("a", 10), usage("a", 10)]);
});
