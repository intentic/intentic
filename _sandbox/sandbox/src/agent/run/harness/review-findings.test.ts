import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { REVIEW_TEXT_MAX, type ReviewFindings } from "@intentic/sandbox-contract/events/review";
import { reviewHooks, reviewTurn } from "./review-findings.js";
import { composeWirePrompt } from "../../prompt/turn-preamble.js";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";

// The review one ReportFindings call pushes, or undefined for an input the hook cannot read.
const reviewOf = async (toolInput: unknown): Promise<ReviewFindings | undefined> => {
    const pushed: AgentEvent[] = [];
    const input = { hook_event_name: "PostToolUse" as const, tool_name: "ReportFindings", tool_input: toolInput, tool_response: {}, tool_use_id: "t1" };
    await reviewHooks((event) => pushed.push(event)).PostToolUse[0]?.hooks[0]?.({ ...input, session_id: "s", transcript_path: "", cwd: "" });
    return pushed.flatMap((event) => (event.kind === "review" ? [event.review] : []))[0];
};

// The ReportFindings input as Claude Code 2.1.302's tool schema spells it.
const REPORT = {
    level: "high",
    findings: [
        {
            file: "src/parse.ts",
            line: 12,
            summary: "Off-by-one drops the last token.",
            short_summary: "Last token dropped",
            failure_scenario: "parse('a b') returns ['a'].",
            category: "correctness",
            verdict: "CONFIRMED",
        },
        { file: "src/cache.ts", summary: "The cache never expires.", verdict: "plausible" },
    ],
};

test("a report becomes the review the card draws, and one that cannot be read becomes none", async () => {
    expect(await reviewOf(REPORT)).toEqual({
        id: expect.any(String),
        source: "claude",
        level: "high",
        findings: [
            {
                file: "src/parse.ts",
                line: 12,
                summary: "Off-by-one drops the last token.",
                title: "Last token dropped",
                scenario: "parse('a b') returns ['a'].",
                category: "correctness",
                verdict: "CONFIRMED",
            },
            { file: "src/cache.ts", summary: "The cache never expires.", verdict: "PLAUSIBLE" },
        ],
    });
    expect(await reviewOf({ findings: "none" })).toBeUndefined();
});

// The skill re-reports its findings with outcomes once it has fixed them: the same card, redrawn.
test("a re-report of the same findings with their outcomes keeps the review's id, and other findings do not", async () => {
    const first = await reviewOf(REPORT);
    const fixed = await reviewOf({ ...REPORT, findings: REPORT.findings.map((finding) => ({ ...finding, outcome: "fixed" })) });
    expect(fixed?.id).toBe(first!.id);
    expect(fixed?.findings.map((finding) => finding.outcome)).toEqual(["fixed", "fixed"]);
    expect((await reviewOf({ findings: [{ file: "src/a.ts", summary: "Another." }] }))?.id).not.toBe(first!.id);
});

test("spellings the card has no chip for, a line that is no line, and runaway prose are left off or cut", async () => {
    const long = "x".repeat(REVIEW_TEXT_MAX + 50);
    expect(await reviewOf({ level: "ultra", findings: [{ file: "a.ts", line: 0, summary: long, verdict: "maybe" }] })).toEqual({
        id: expect.any(String),
        source: "claude",
        findings: [{ file: "a.ts", summary: `${long.slice(0, REVIEW_TEXT_MAX - 1)}…` }],
    });
});

test.each([
    [true, { prompt: "/code-review", command: "code-review" }],
    // A command list not learned yet leaves `command` unset; the words still say it, behind the daemon's notes too.
    [true, { prompt: "/code-review high src/" }],
    [true, { prompt: composeWirePrompt([LANDING_CHECKS_NOTE], "/code-review") }],
    // A fresh session judging another conversation's work.
    [true, { prompt: "look this over", reviewScope: "git diff a..b" }],
    [false, { prompt: "please run /code-review later" }],
    [false, { prompt: "/code-reviewer" }],
    [false, { prompt: "/compact", command: "compact" }],
])("whether a turn runs a review is %s for %j", (review, spec) => {
    expect(reviewTurn(spec)).toBe(review);
});
