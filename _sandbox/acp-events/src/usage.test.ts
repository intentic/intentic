import type { CumulativeUsage, SessionUpdate, Usage } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type AnsweredPrompt, usageLedger } from "./usage.js";

// What an ACP turn cost, from whichever place its agent says it: per model call, per prompt in its own words, on the prompt
// response, or as the session's running total.

const frame = (inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheCreationTokens = 0) => ({ kind: "usage" as const, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens });
const call = (usage: Usage): SessionUpdate => ({ sessionUpdate: "token_usage", usage });
const total = (cumulativeUsage?: CumulativeUsage | null): SessionUpdate => ({ sessionUpdate: "usage_update", used: 1, size: 10, ...(cumulativeUsage === undefined ? {} : { cumulativeUsage }) });
const ran = (inputTokens: number, outputTokens: number): CumulativeUsage => ({ totalTokens: inputTokens + outputTokens, inputTokens, outputTokens });
const ended: AnsweredPrompt = { stopReason: "end_turn" };

describe("usage on the prompt response", () => {
    const reply = (inputTokens: number, outputTokens: number, cachedReadTokens = 0): AnsweredPrompt => ({
        ...ended,
        usage: { totalTokens: inputTokens + outputTokens, inputTokens, outputTokens, cachedReadTokens },
    });

    test("a session's running totals are read as what each turn added", () => {
        const usage = usageLedger();
        expect(usage.taken("s-1", reply(1_000, 100, 800))).toEqual(frame(1_000, 100, 800));
        expect(usage.taken("s-1", reply(2_500, 180, 2_000))).toEqual(frame(1_500, 80, 1_200));
        // Another session of the same process counts apart, and so does the same session in another process.
        expect(usage.taken("s-2", reply(300, 30))).toEqual(frame(300, 30));
        expect(usageLedger().taken("s-1", reply(300, 30))).toEqual(frame(300, 30));
    });

    test("a reading smaller than the last is a turn's own count, and a response with no usage reports none", () => {
        const usage = usageLedger();
        usage.taken("s-1", reply(5_000, 500));
        expect(usage.taken("s-1", reply(900, 90))).toEqual(frame(900, 90));
        expect(usage.taken("s-1", ended)).toBeUndefined();
        expect(usage.taken("s-1", undefined)).toBeUndefined();
    });
});

describe("usage per model call", () => {
    test.each<[string, Usage, AgentEvent]>([
        ["input is counted apart from what the cache served and stored", { totalTokens: 1_100, inputTokens: 1_000, outputTokens: 100, cachedReadTokens: 700, cachedWriteTokens: 200 }, frame(100, 100, 700, 200)],
        ["an output left out is the rest of the total", { totalTokens: 1_100, inputTokens: 1_000 }, frame(1_000, 100)],
        ["an input left out is the rest of the total", { totalTokens: 1_100, outputTokens: 100, cachedReadTokens: 700 }, frame(300, 100, 700)],
        ["a total alone is input", { totalTokens: 1_100, inputTokens: null }, frame(1_100, 0)],
    ])("%s", (_title, reported, expected) => {
        const usage = usageLedger();
        usage.heard("s-1", call(reported));
        expect(usage.taken("s-1", ended)).toEqual(expected);
    });

    test("a turn is the sum of its calls, its subagents' included, and each call is counted once", () => {
        const usage = usageLedger();
        usage.heard("s-1", call(ran(100, 10)));
        usage.heard("s-1", call(ran(50, 5)), true);
        usage.heard("s-2", call(ran(7, 7)));
        expect(usage.taken("s-1", ended)).toEqual(frame(150, 15));
        expect(usage.taken("s-1", ended)).toBeUndefined();
        // A call that finished between turns is on the next one's frame.
        usage.heard("s-1", call(ran(20, 2)));
        usage.heard("s-1", call(ran(100, 10)));
        expect(usage.taken("s-1", undefined)).toEqual(frame(120, 12));
    });

    test("an agent that says it in every place is read once, off its calls", () => {
        const usage = usageLedger();
        usage.opened("s-1", "new");
        usage.heard("s-1", call(ran(100, 10)));
        usage.heard("s-1", total(ran(400, 40)));
        expect(usage.taken("s-1", { ...ended, usage: { totalTokens: 330, inputTokens: 300, outputTokens: 30 } })).toEqual(frame(100, 10));
        // Its total moving on a turn that made no call of its own is not a turn's usage.
        usage.heard("s-1", total(ran(900, 90)));
        expect(usage.taken("s-1", ended)).toBeUndefined();
    });

    test("prompts an agent reports in its own words are summed, and give way to its calls", () => {
        const usage = usageLedger();
        usage.reported("s-1", { ...ran(1_000, 100), cachedReadTokens: 700 });
        usage.reported("s-1", ran(50, 5));
        expect(usage.taken("s-1", ended)).toEqual(frame(350, 105, 700));
        usage.reported("s-1", ran(1_000, 100));
        usage.heard("s-1", call(ran(100, 10)));
        expect(usage.taken("s-1", ended)).toEqual(frame(100, 10));
        expect(usage.taken("s-1", ended)).toBeUndefined();
    });

    test("a turn's prompts are priced together, and not at all once one of them names no price", () => {
        const usage = usageLedger();
        usage.reported("s-1", { ...ran(100, 10), costUsd: 0.5 });
        usage.reported("s-1", { ...ran(50, 5), costUsd: 0.25 });
        expect(usage.taken("s-1", ended)).toEqual({ ...frame(150, 15), costUsd: 0.75 });
        usage.reported("s-1", { ...ran(100, 10), costUsd: 0.5 });
        usage.reported("s-1", ran(50, 5));
        usage.reported("s-1", { ...ran(1, 1), costUsd: 0.25 });
        expect(usage.taken("s-1", ended)).toEqual(frame(151, 16));
        // The next turn is priced on its own.
        usage.reported("s-1", { ...ran(1, 1), costUsd: 0.25 });
        expect(usage.taken("s-1", ended)).toEqual({ ...frame(1, 1), costUsd: 0.25 });
    });

    test("what reopening a session replays is not counted again", () => {
        const usage = usageLedger();
        usage.heard("s-1", call(ran(5_000, 500)));
        usage.reported("s-1", ran(5_000, 500));
        usage.opened("s-1", "restored");
        usage.heard("s-1", call(ran(100, 10)));
        expect(usage.taken("s-1", ended)).toEqual(frame(100, 10));
    });
});

describe("a running total alone", () => {
    test("a new session's turns are what it grew by, whatever was said in between", () => {
        const usage = usageLedger();
        usage.opened("s-1", "new");
        usage.heard("s-1", total(ran(100, 10)));
        usage.heard("s-1", total(ran(300, 30)));
        expect(usage.taken("s-1", ended)).toEqual(frame(300, 30));
        // An update of the context alone, a repeat, and a subagent's own total, which this one includes, add nothing.
        usage.heard("s-1", total());
        usage.heard("s-1", total(ran(300, 30)));
        usage.heard("s-1", total(ran(9_000, 900)), true);
        expect(usage.taken("s-1", ended)).toBeUndefined();
        // One that started over counts from nothing again.
        usage.heard("s-1", total(ran(350, 35)));
        usage.heard("s-1", total(ran(80, 8)));
        expect(usage.taken("s-1", ended)).toEqual(frame(130, 13));
    });

    test("a reopened session's history is never a turn's usage", () => {
        const usage = usageLedger();
        usage.heard("s-1", total(ran(50_000, 5_000)));
        usage.opened("s-1", "restored");
        usage.heard("s-1", total(ran(50_100, 5_010)));
        expect(usage.taken("s-1", ended)).toEqual(frame(100, 10));
        // Reopened with no total said: the first reading is where counting starts, and so it is after one taken back.
        usage.opened("s-2", "restored");
        usage.heard("s-2", total(ran(50_000, 5_000)));
        expect(usage.taken("s-2", ended)).toBeUndefined();
        usage.heard("s-1", total(null));
        usage.heard("s-1", total(ran(60_000, 6_000)));
        expect(usage.taken("s-1", ended)).toBeUndefined();
    });
});
