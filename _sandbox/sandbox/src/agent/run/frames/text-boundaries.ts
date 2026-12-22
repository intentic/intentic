import { proseBlocks } from "@intentic/acp-events/prose";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";

/** `frames`, with a `text_end` before whatever ends a block its loop left open (acp-events' prose.ts, where a computer's
 *  own turns read the same rule). Run once, at the turn's one exit (stream-agent.ts). */
export async function* withTextBoundaries(frames: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
    const owed = proseBlocks();
    for await (const frame of frames) {
        const closing = owed(frame);
        if (closing !== undefined) {
            yield closing;
        }
        yield frame;
    }
}
