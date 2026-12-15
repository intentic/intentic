import { beginPulse, endPulse } from "../turn/turn-pulse.js";
import { MessageTally } from "./message-tally.js";
import { resetTokenMeter, turnSpend } from "./token-meter.js";
import { learnUsdRates, resetUsdRates } from "./usd-rates.js";

const frames = <T>(generator: Generator<T>): T[] => [...generator];

afterEach(() => {
    resetTokenMeter();
    resetUsdRates();
});

// What a result's per-model accounting says, for teaching a rate: $1 per million input-token equivalents.
const priced = (model: string): Parameters<typeof learnUsdRates>[0] => ({
    [model]: { inputTokens: 1_000_000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 1, contextWindow: 200_000, maxOutputTokens: 32_000 },
});

describe("a stream's messages, counted for what they spent", () => {
    it("counts a message read twice once, adding only what grew between the readings, onto the conversation's meter", () => {
        beginPulse({ conversationId: "sub-a", turnId: "t1", provider: "claude", harness: "native", account: "radarsu", startedAt: 0 });
        const tally = new MessageTally("sub-a");
        expect(tally.take("m1", { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 500 })).toEqual({ input: 2, output: 10, cacheRead: 500, cacheWrite: 0 });
        expect(tally.take("m1", { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 500 })).toBeUndefined();
        expect(tally.take("m1", { input_tokens: 2, output_tokens: 25, cache_read_input_tokens: 500 })).toEqual({ input: 0, output: 15, cacheRead: 0, cacheWrite: 0 });
        expect(turnSpend("sub-a", "t1")?.weighted).toBe(2 + 25 * 5 + 50);
        expect(frames(tally.owedFrames())).toEqual([{ kind: "usage", inputTokens: 2, outputTokens: 25, cacheReadTokens: 500, cacheCreationTokens: 0, stream: tally.stream }]);
        endPulse("sub-a", "t1");
    });

    it("owes nothing a result accounted for, says what it owes once, and frames a result's own spend off the running total", () => {
        const tally = new MessageTally(undefined, 1.5);
        tally.take("m1", { output_tokens: 10 });
        expect(frames(tally.resultFrames({ usage: { output_tokens: 10 }, total_cost_usd: 2, num_turns: 1 }, { fingerprint: "abc" }))).toEqual([
            { kind: "usage", costUsd: 0.5, outputTokens: 10, numTurns: 1, promptFingerprint: "abc", stream: tally.stream },
        ]);
        tally.take("m2", { output_tokens: 4, cache_creation_input_tokens: null });
        expect(frames(tally.owedFrames())).toEqual([{ kind: "usage", inputTokens: 0, outputTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0, stream: tally.stream }]);
        expect(frames(tally.owedFrames())).toEqual([]);
        // A result with no accounting at all says nothing.
        expect(frames(tally.resultFrames({ duration_ms: 5 }))).toEqual([]);
    });

    it("says everything it counted so far as its stream's spend, which results and owed frames do not reset", () => {
        const tally = new MessageTally(undefined);
        tally.take("m1", { input_tokens: 3, output_tokens: 10, cache_read_input_tokens: 400 });
        tally.take("m1", { input_tokens: 3, output_tokens: 30, cache_read_input_tokens: 400 });
        expect(tally.spendFrame()).toEqual({ kind: "spend", stream: tally.stream, inputTokens: 3, outputTokens: 30, cacheReadTokens: 400, cacheCreationTokens: 0 });
        frames(tally.resultFrames({ usage: { input_tokens: 3, output_tokens: 30 } }));
        tally.take("m2", { input_tokens: 1, output_tokens: 5, cache_creation_input_tokens: 60 });
        expect(tally.spendFrame()).toEqual({ kind: "spend", stream: tally.stream, inputTokens: 4, outputTokens: 35, cacheReadTokens: 400, cacheCreationTokens: 60 });
        // Each stream under an id of its own.
        expect(new MessageTally(undefined).stream).not.toBe(tally.stream);
    });

    // #74: a turn a provider outage ended after an hour, eight subagents' work in it, was filed at $0.
    it("prices what a stream owes at each model's learned rate, the subagents' models included", () => {
        learnUsdRates({ ...priced("claude-opus-5-5"), ...priced("claude-haiku-5-5") });
        const tally = new MessageTally(undefined);
        tally.take("m1", { input_tokens: 100_000, output_tokens: 20_000 }, "claude-opus-5-5");
        tally.take("m2", { cache_read_input_tokens: 1_000_000 }, "claude-haiku-5-5");
        // 100k + 5 × 20k = 200k equivalents of Opus, a tenth of 1M of Haiku: $0.30 at $1 per million.
        const [frame] = frames(tally.owedFrames());
        expect(frame).toMatchObject({ kind: "usage", inputTokens: 100_000, outputTokens: 20_000, cacheReadTokens: 1_000_000 });
        expect((frame as { costUsd?: number }).costUsd).toBeCloseTo(0.3, 10);
    });

    it("leaves what it owes unpriced while any model it spent on has no rate yet", () => {
        learnUsdRates(priced("claude-opus-5-5"));
        const tally = new MessageTally(undefined);
        tally.take("m1", { input_tokens: 10 }, "claude-opus-5-5");
        tally.take("m2", { input_tokens: 10 }, "claude-sonnet-5-5");
        expect(frames(tally.owedFrames())[0]).not.toHaveProperty("costUsd");
        tally.take("m3", { input_tokens: 10 });
        expect(frames(tally.owedFrames())[0]).not.toHaveProperty("costUsd");
    });

    it("reads a crash's zeroed result over messages that spent as accounting for nothing: what they spent is owed", () => {
        learnUsdRates(priced("claude-opus-5-5"));
        const tally = new MessageTally(undefined, 4);
        tally.take("m1", { input_tokens: 1_000_000 }, "claude-opus-5-5");
        const [frame] = frames(tally.resultFrames({ usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0 }));
        expect(frame).toMatchObject({ kind: "usage", costUsd: 1, inputTokens: 1_000_000 });
        // Once owed, it is said once; a later real result still frames its own spend off the carried total.
        expect(frames(tally.owedFrames())).toEqual([]);
        expect(frames(tally.resultFrames({ total_cost_usd: 6 }))).toEqual([{ kind: "usage", costUsd: 2, stream: tally.stream }]);
    });

    it("counts a message with no id as it comes, and nothing for one with no usage", () => {
        const tally = new MessageTally(undefined);
        expect(tally.take(undefined, { input_tokens: 7 })).toEqual({ input: 7, output: 0, cacheRead: 0, cacheWrite: 0 });
        expect(tally.take("m1", undefined)).toBeUndefined();
    });
});
