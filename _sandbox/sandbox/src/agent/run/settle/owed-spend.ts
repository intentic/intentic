import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { UsageFrame } from "../turn/turn-usage.js";

/* WHAT A TURN'S STREAMS SPENT THAT NO USAGE FRAME ACCOUNTED FOR, said when its frames end without one. A runtime that has
   not wound down fifteen seconds after a stop is walked away from (frames/stop-grace.ts), and the usage frame it would
   have ended on is never read: what it said as it counted (its `spend` frames) is all there is. Tokens only, so the row
   reads as unpriced. A stream that ends its own way says what it owes itself, priced where it can be
   (spend/message-tally.ts), and nothing is added here; a usage frame naming no stream is a relayed turn's own reckoning
   of every stream before it (settle/runner-spend.ts). */

type SpendFrame = Extract<AgentEvent, { kind: "spend" }>;

const owedOf = (stream: string, latest: SpendFrame, accounted: SpendFrame | undefined): UsageFrame | undefined => {
    const owed = {
        inputTokens: latest.inputTokens - (accounted?.inputTokens ?? 0),
        outputTokens: latest.outputTokens - (accounted?.outputTokens ?? 0),
        cacheReadTokens: latest.cacheReadTokens - (accounted?.cacheReadTokens ?? 0),
        cacheCreationTokens: latest.cacheCreationTokens - (accounted?.cacheCreationTokens ?? 0),
    };
    return Object.values(owed).every((tokens) => tokens <= 0) ? undefined : { kind: "usage", ...owed, stream };
};

/** The same frames, with what their streams still owe ahead of `done`, or after the last frame where none came. */
export async function* withOwedSpend(frames: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
    // Each stream's newest running total, and the total its last usage frame stood at.
    const latest = new Map<string, SpendFrame>();
    const accounted = new Map<string, SpendFrame>();
    const settle = (streams: Iterable<string>): void => {
        for (const stream of streams) {
            const total = latest.get(stream);
            if (total !== undefined) {
                accounted.set(stream, total);
            }
        }
    };
    const owed = (): UsageFrame[] => {
        const due = [...latest].flatMap(([stream, total]) => owedOf(stream, total, accounted.get(stream)) ?? []);
        settle(latest.keys());
        return due;
    };
    try {
        for await (const frame of frames) {
            if (frame.kind === "spend") {
                latest.set(frame.stream, frame);
            } else if (frame.kind === "usage") {
                settle(frame.stream === undefined ? latest.keys() : [frame.stream]);
            } else if (frame.kind === "done") {
                yield* owed();
            }
            yield frame;
        }
    } catch (error) {
        yield* owed();
        throw error;
    }
    yield* owed();
}
