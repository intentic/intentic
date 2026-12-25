import { type AgentEvent, type AttachFrame, isTurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { TranscriptFold, userRow } from "@intentic/sandbox-contract/transcript-fold";
import type { DaemonClient } from "../daemon-client.js";

/* An in-memory DaemonClient double: scenario-driven canned AgentEvent streams per prompt keyword. */

export interface FakeDaemon {
    readonly client: DaemonClient;
    // Every /agent/reply the bridge posted, in order; filter by `kind` to assert on one card type.
    readonly replies: AgentReply[];
    readonly turns: AgentTurn[];
}

export const fakeDaemon = (scenario: (prompt: string) => AgentEvent[]): FakeDaemon => {
    const replies: FakeDaemon["replies"] = [];
    const turns: AgentTurn[] = [];
    return {
        replies,
        turns,
        client: {
            async *streamTurn(turn, signal) {
                turns.push(turn);
                const startedAt = Date.now();
                const fold = new TranscriptFold([userRow(turn.prompt, startedAt, [])]);
                let seq = 0;
                yield { kind: "attached", run: `run-${turns.length}`, startedAt, seq, rows: structuredClone(fold.rows) };
                for (const event of scenario(turn.prompt)) {
                    if (signal.aborted) {
                        throw new Error("aborted");
                    }
                    for (const patch of fold.apply(event)) {
                        yield { kind: "patch", seq: ++seq, patch } satisfies AttachFrame;
                    }
                    if (isTurnFact(event)) {
                        yield { kind: "fact", seq: ++seq, fact: event } satisfies AttachFrame;
                    }
                }
                for (const patch of fold.finish("settled")) {
                    yield { kind: "patch", seq: ++seq, patch } satisfies AttachFrame;
                }
                yield { kind: "end" };
            },
            postReply: async (reply) => {
                replies.push(reply);
            },
            getSession: async () => [
                { role: "user", text: "earlier question" },
                { role: "assistant", text: "earlier answer" },
            ],
            listSessions: async () => {},
        },
    };
};
