import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";

/** A held turn's frames as its parent is sent them (runner-service.ts): its `spend` frames only to a parent that asked
 *  for them (RunnerTurn.relaySpend), since one from before them could not read the frame. */
export async function* forParent(input: Pick<RunnerTurn, "relaySpend">, frames: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
    for await (const event of frames) {
        if (event.kind !== "spend" || input.relaySpend === true) {
            yield event;
        }
    }
}
