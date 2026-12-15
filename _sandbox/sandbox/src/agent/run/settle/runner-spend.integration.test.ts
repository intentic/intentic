import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { waitFor } from "@intentic/testing/bun";
import { openRunnerSpend, resetRunnerSpend, runnerSpend } from "./runner-spend.js";

afterEach(() => resetRunnerSpend());

const spent = (stream: string, input: number, output: number, cacheRead = 0): AgentEvent => ({
    kind: "spend",
    stream,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: 0,
});

// Every frame one dispatch passes on, the relayed ones through its book.
const relay = (frames: readonly AgentEvent[]): AgentEvent[] => {
    const book = runnerSpend(() => "lent");
    return frames.flatMap((frame) => book.pass(frame));
};

const usages = (frames: readonly AgentEvent[]): AgentEvent[] => frames.filter((frame) => frame.kind === "usage");

describe("what a runner's streams counted, booked once", () => {
    it("books what a stream cut before its result counted, as one owed frame ahead of the turn's end", () => {
        const frames = relay([
            spent("s1", 10, 100, 5_000),
            { kind: "tool_call", id: "t", name: "Bash", category: "execute", status: "in_progress" },
            spent("s1", 12, 300, 9_000),
            // The relay's own word on the cut, then its end.
            { kind: "error", message: "The runner no longer holds this turn: it restarted while the link was down." },
            { kind: "done" },
        ]);

        expect(frames.slice(-2)).toStrictEqual([
            { kind: "usage", account: "lent", inputTokens: 12, outputTokens: 300, cacheReadTokens: 9_000, cacheCreationTokens: 0 },
            { kind: "done" },
        ]);
        // Nothing relayed is changed or dropped on the way.
        expect(frames.filter((frame) => frame.kind === "spend")).toHaveLength(2);
    });

    it("owes nothing a usage frame accounted for, and only what a stream counted after its last one", () => {
        const accounted: AgentEvent = { kind: "usage", stream: "s1", costUsd: 0.4, inputTokens: 12, outputTokens: 300, numTurns: 2 };
        const frames = relay([spent("s1", 12, 300), accounted, spent("s1", 20, 340), spent("s1", 20, 340), { kind: "done" }]);

        // The usage frame goes on as it came, and a frame read twice adds nothing.
        expect(usages(frames)).toStrictEqual([accounted, { kind: "usage", account: "lent", inputTokens: 8, outputTokens: 40, cacheReadTokens: 0, cacheCreationTokens: 0 }]);
    });

    it("books each of a dispatch's runs once: the cut one as the next starts, the one that finished by its own frame", () => {
        const finished: AgentEvent = { kind: "usage", stream: "s2", costUsd: 1.6, inputTokens: 46, outputTokens: 12_305 };
        const frames = relay([
            spent("s1", 30, 900),
            { kind: "agent_notice", level: "info", text: "The runner restarted while this turn ran there." },
            { kind: "delta", text: "carrying on" },
            spent("s2", 46, 12_305),
            finished,
            { kind: "done" },
        ]);

        expect(frames.map((frame) => frame.kind)).toStrictEqual(["spend", "agent_notice", "delta", "usage", "spend", "usage", "done"]);
        expect(usages(frames)).toStrictEqual([{ kind: "usage", account: "lent", inputTokens: 30, outputTokens: 900, cacheReadTokens: 0, cacheCreationTokens: 0 }, finished]);
    });

    it("nets what was booked of a cut turn off its result when the turn finished on the runner and came home later", () => {
        // The dispatch that stopped following it books what it saw.
        expect(usages(relay([spent("s1", 10, 100), spent("s1", 12, 300), { kind: "error", message: "never came back" }, { kind: "done" }]))).toMatchObject([
            { inputTokens: 12, outputTokens: 300 },
        ]);

        // The next dispatch collects it from the count the runner was told: a frame already seen, the work after, its result.
        const result: AgentEvent = { kind: "usage", stream: "s1", costUsd: 2.5, inputTokens: 20, outputTokens: 700, numTurns: 9 };
        const collected = relay([spent("s1", 12, 300), spent("s1", 20, 700), result, { kind: "done" }]);

        // The result goes on less what was booked; its cost stands whole, since nothing booked carried one.
        expect(usages(collected)).toStrictEqual([{ kind: "usage", stream: "s1", costUsd: 2.5, inputTokens: 8, outputTokens: 400, numTurns: 9 }]);
        // Accounted for now: a later result for that stream is not netted again.
        expect(usages(relay([result]))).toStrictEqual([result]);
    });

    it("books a turn cut twice only past what the first cut booked, and nets both off the result that comes at last", () => {
        relay([spent("s1", 12, 300), { kind: "done" }]);
        // Collected and cut again: only what it did since the first cut is owed.
        expect(usages(relay([spent("s1", 12, 300), spent("s1", 15, 500), { kind: "done" }]))).toMatchObject([{ inputTokens: 3, outputTokens: 200 }]);

        const result: AgentEvent = { kind: "usage", stream: "s1", inputTokens: 18, outputTokens: 650 };
        expect(usages(relay([spent("s1", 18, 650), result, { kind: "done" }]))).toStrictEqual([{ kind: "usage", stream: "s1", inputTokens: 3, outputTokens: 150 }]);
    });

    it("nets a result that comes home after this sandbox restarted off what the dispatch before the restart booked", async () => {
        const history = mkdtempSync(join(tmpdir(), "runner-spend-"));
        const kept = join(history, "runner-spend-booked.json");
        await openRunnerSpend(history);
        // The restart drops the link: the dispatch unwinds and books what it saw.
        relay([spent("s1", 12, 300), { kind: "done" }]);
        await waitFor(() => expect(existsSync(kept)).toBe(true));

        // This sandbox again, with nothing in memory and the file as it was left.
        resetRunnerSpend();
        await openRunnerSpend(history);
        const result: AgentEvent = { kind: "usage", stream: "s1", inputTokens: 20, outputTokens: 700 };
        expect(usages(relay([spent("s1", 20, 700), result, { kind: "done" }]))).toStrictEqual([{ kind: "usage", stream: "s1", inputTokens: 8, outputTokens: 400 }]);
        // Accounted for, so out of the file too.
        await waitFor(() => expect(JSON.parse(readFileSync(kept, "utf8"))).toStrictEqual([]));
    });

    it("leaves what was booked longer ago than the runner keeps a turn out of the book it reads back", async () => {
        const history = mkdtempSync(join(tmpdir(), "runner-spend-"));
        await openRunnerSpend(history);
        relay([spent("s1", 12, 300), { kind: "done" }]);
        await waitFor(() => expect(existsSync(join(history, "runner-spend-booked.json"))).toBe(true));

        resetRunnerSpend();
        await openRunnerSpend(history, () => Date.now() + 26 * 60 * 60_000);
        const result: AgentEvent = { kind: "usage", stream: "s1", inputTokens: 20, outputTokens: 700 };
        expect(usages(relay([result]))).toStrictEqual([result]);
    });

    it("leaves frames with no stream alone and owes nothing where no stream counted", () => {
        const book = runnerSpend(() => undefined);
        const plain: AgentEvent = { kind: "usage", costUsd: 0.25, inputTokens: 1_000, outputTokens: 200 };

        expect(book.pass(plain)).toStrictEqual([plain]);
        expect(book.pass({ kind: "done" })).toStrictEqual([{ kind: "done" }]);
        expect(book.owed()).toBeUndefined();
    });
});
