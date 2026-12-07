import type { SessionBlock } from "./claude-session-copy.js";
import { PRUNE_TOOL, type PruneAsk, prunePlan, pruneStub } from "./claude-session-prune.js";
import { callsAndResults } from "./claude-session-trim.js";

// Hand-written blocks, so which results a selector clears is read straight off the list.

const lines = (count: number, word: string): string => Array.from({ length: count }, (_, index) => `${word} ${index}: output long enough to beat a stub`).join("\n");

const use = (id: string, name: string, input: object): SessionBlock => ({ type: "tool_use", id, name, input });
const result = (id: string, content: string): SessionBlock => ({ type: "tool_result", tool_use_id: id, content });

const BLOCKS = [
    use("b1", "Bash", { command: "pnpm test" }),
    result("b1", lines(40, "test")),
    use("r1", "Read", { file_path: "src/big.ts" }),
    result("r1", lines(30, "line")),
    use("w1", "mcp__web__browser_snapshot", {}),
    result("w1", lines(20, "node")),
    use("s1", "Bash", { command: "git status" }),
    result("s1", "clean"),
    use("b2", "Bash", { command: "pnpm build" }),
    result("b2", lines(5, "build")),
];

const cleared = (ask: PruneAsk, blocks: readonly SessionBlock[] = BLOCKS, callId?: string): string[] => [...prunePlan(blocks, ask, callId).cleared.keys()];

describe("prunePlan", () => {
    it("clears a result matching any one selector, every field of a selector having to match", () => {
        expect(cleared({ clear: [{ tool: "Bash", command: "pnpm" }] })).toEqual(["b1", "b2"]);
        expect(cleared({ clear: [{ tool: "Read" }, { command: "build" }] })).toEqual(["r1", "b2"]);
        expect(cleared({ clear: [{ file: "big.ts" }] })).toEqual(["r1"]);
    });

    it("matches a tool by prefix when the name ends in *", () => {
        expect(cleared({ clear: [{ tool: "mcp__web__*" }] })).toEqual(["w1"]);
    });

    it("selects by size and by recency", () => {
        // 40 and 30 lines of ~45 characters are past 300 tokens; 20 lines are not.
        expect(cleared({ clear: [{ min_tokens: 300 }] })).toEqual(["b1", "r1"]);
        // The newest two results (s1, b2) stay out of before_last: 2.
        expect(cleared({ clear: [{ before_last: 2 }] })).toEqual(["b1", "r1", "w1"]);
    });

    it("leaves a result no longer than its stub as it was, even when {} names everything", () => {
        expect(cleared({ clear: [{}] })).toEqual(["b1", "r1", "w1", "b2"]);
    });

    it("never clears the prune's own call, its result, or anything after it", () => {
        const blocks = [
            ...BLOCKS.slice(0, 4),
            use("p1", PRUNE_TOOL, { clear: [{}] }),
            result("p1", lines(10, "pruned")),
            ...BLOCKS.slice(4),
        ];
        expect(cleared({ clear: [{}] }, blocks, "p1")).toEqual(["b1", "r1"]);
        // Measured before the call is in the session, the plan reads the whole chain but still skips earlier prunes.
        expect(cleared({ clear: [{}] }, blocks)).toEqual(["b1", "r1"]);
    });

    it("keeps every other result's id in the plan, so the copy leaves their calls whole", () => {
        const plan = prunePlan(BLOCKS, { clear: [{ tool: "Read" }] });
        expect([...plan.kept]).toEqual(["b1", "w1", "s1", "b2"]);
    });
});

describe("pruneStub", () => {
    const stubOf = (block: SessionBlock, call: SessionBlock): string => {
        const { results } = callsAndResults([call, block]);
        return pruneStub(results[0]!);
    };

    it("says the model cleared it and where its full output was saved", () => {
        expect(stubOf(result("b1", `${lines(3, "x")}\nFull output saved to: /tmp/out/b1.txt.`), use("b1", "Bash", { command: "pnpm test" }))).toBe(
            "[Cleared by you with context prune: Bash pnpm test, was 4 lines. Full output: /tmp/out/b1.txt]",
        );
    });

    it("points a cleared read back at its file, and says when nothing kept the output", () => {
        expect(stubOf(result("r1", lines(2, "y")), use("r1", "Read", { file_path: "/srv/app/a.ts" }))).toBe(
            "[Cleared by you with context prune: Read /srv/app/a.ts, was 2 lines. The file is on disk: read /srv/app/a.ts again for it.]",
        );
        expect(stubOf(result("g1", "one"), use("g1", "Grep", { pattern: "TODO" }))).toBe(
            "[Cleared by you with context prune: Grep TODO, was 1 line. Not kept on disk.]",
        );
    });
});
