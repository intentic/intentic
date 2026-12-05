import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { PROMPT_WAIT_KEY, promptWaitText, withPromptWait } from "./prompt-wait.js";

// A runtime driven by hand: each frame is pushed when the test says, and `end` finishes the stream.
const scripted = () => {
    const queue: AgentEvent[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    async function* frames(): AsyncGenerator<AgentEvent> {
        for (;;) {
            const next = queue.shift();
            if (next !== undefined) {
                yield next;
                continue;
            }
            if (ended) {
                return;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    }
    return {
        frames: frames(),
        push: (...events: AgentEvent[]) => {
            queue.push(...events);
            wake?.();
        },
        end: () => {
            ended = true;
            wake?.();
        },
    };
};

// Reads the decorated stream into a list as it goes, so a test can look between pushes.
const reading = (frames: AsyncIterable<AgentEvent>) => {
    const seen: AgentEvent[] = [];
    const done = (async () => {
        for await (const event of frames) {
            seen.push(event);
        }
    })();
    return { seen, done };
};

const statuses = (seen: readonly AgentEvent[]) => seen.filter((event) => event.kind === "agent_status" && event.key === PROMPT_WAIT_KEY);

afterEach(() => {
    jest.useRealTimers();
});

test("a request unanswered for ten seconds puts the line up, said again each minute, and the model's first word clears it", async () => {
    jest.useFakeTimers();
    const runtime = scripted();
    const { seen, done } = reading(withPromptWait(runtime.frames));
    runtime.push({ kind: "init", model: "qwen3-coder" });
    await advanceTimersByTimeAsync(9_000);
    expect(statuses(seen)).toEqual([]);

    await advanceTimersByTimeAsync(2_000);
    expect(statuses(seen)).toEqual([{ kind: "agent_status", key: PROMPT_WAIT_KEY, text: promptWaitText(10_000, undefined) }]);
    await advanceTimersByTimeAsync(3 * 60_000);
    expect(statuses(seen).at(-1)).toMatchObject({ text: expect.stringContaining("3 min so far") });

    runtime.push({ kind: "delta", text: "Done." });
    runtime.end();
    await done;
    expect(seen.slice(-2)).toEqual([
        { kind: "agent_status", key: PROMPT_WAIT_KEY, text: null },
        { kind: "delta", text: "Done." },
    ]);
});

test("nothing is said while a tool runs; its result starts the next wait, sized by what the turn last sent", async () => {
    jest.useFakeTimers();
    const runtime = scripted();
    const { seen, done } = reading(withPromptWait(runtime.frames, { afterMs: 1_000 }));
    runtime.push(
        { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress" },
        { kind: "context_usage", tokens: 24_000, contextWindow: 32_768 },
    );
    await advanceTimersByTimeAsync(10 * 60_000);
    expect(statuses(seen)).toEqual([]);

    runtime.push({ kind: "tool_call_update", id: "t1", status: "completed" });
    await advanceTimersByTimeAsync(1_500);
    expect(statuses(seen)).toEqual([{ kind: "agent_status", key: PROMPT_WAIT_KEY, text: expect.stringContaining("about 24,000 tokens") }]);
    runtime.end();
    await done;
});

test("a subagent's words do not answer the turn's own request", async () => {
    jest.useFakeTimers();
    const runtime = scripted();
    const { seen, done } = reading(withPromptWait(runtime.frames, { afterMs: 1_000 }));
    await advanceTimersByTimeAsync(1_500);
    runtime.push({ kind: "delta", text: "child", parentToolUseId: "task-1" });
    await advanceTimersByTimeAsync(10);
    expect(statuses(seen)).toHaveLength(1);
    runtime.end();
    await done;
});
