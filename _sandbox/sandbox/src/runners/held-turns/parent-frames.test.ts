import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { forParent } from "./parent-frames.js";

async function* relayed(frames: readonly AgentEvent[]): AsyncGenerator<AgentEvent> {
    yield* frames;
}

const collected = async (frames: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const out: AgentEvent[] = [];
    for await (const frame of frames) {
        out.push(frame);
    }
    return out;
};

// A parent from before `spend` frames could not read one (its transcript fold has no case for it), so only a parent that
// asks for them is sent them.
test("a turn's spend frames go only to a parent that asked for them, every other frame to any", async () => {
    const delta: AgentEvent = { kind: "delta", text: "working" };
    const spend: AgentEvent = { kind: "spend", stream: "s", inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 0 };
    const usage: AgentEvent = { kind: "usage", stream: "s", costUsd: 0.1, inputTokens: 1, outputTokens: 2 };
    const frames: AgentEvent[] = [delta, spend, usage, { kind: "done" }];

    expect(await collected(forParent({}, relayed(frames)))).toStrictEqual([delta, usage, { kind: "done" }]);
    expect(await collected(forParent({ relaySpend: true }, relayed(frames)))).toStrictEqual(frames);
});
