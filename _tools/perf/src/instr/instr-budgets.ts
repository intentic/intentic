import type { Budget } from "../baseline.js";

// Two scenarios over the same input, the second through a cache or an incremental path: their ratio is the claim, and a
// ratio moves little with the CPU, the Node patch or the input's exact size, where a raw instruction count moves with all
// three.
const ratio =
    (numerator: string, denominator: string): Budget["value"] =>
    (measured) =>
        measured[numerator]!["instructions"]! / measured[denominator]!["instructions"]!;

const instructions = (scenario: string): Pick<Budget, "reads" | "value"> => ({
    reads: [scenario],
    value: (measured) => measured[scenario]!["instructions"]!,
});

/** What the instruction counts may not exceed. Everything else they measure is a report against baselines/instr.json. */
export const INSTR_BUDGETS: readonly Budget[] = [
    // Node 26, 2027-01-02. Allow about 20–25% above 109.6M and 9.5M. The earlier layout helpers compiled per-call
    // RegExps, re-measured wrapped lines quadratically and redrew the spinner on every row (314.2M); sessionDisplayIn
    // split and sliced every environment line (150.0M).
    {
        name: "local-agent-layout: rich CLI run and text layout",
        claim: "rendering a full rich-mode report, 200 live frames, 100 wraps and 200 truncations stays below 135 million instructions",
        ...instructions("local-agent-layout"),
        max: 135_000_000,
    },
    {
        name: "local-agent-session-display: 500 parses of a 150-variable environment",
        claim: "extracting the five display variables by key prefix stays below 12 million instructions",
        ...instructions("local-agent-session-display"),
        max: 12_000_000,
    },
    // Node 26, 2027-01-02. Allow about 20% above 42.6M and 844M. Repeating the old per-row schema checks
    // cost 273M. Resampling every repeated source row cost 1,416M.
    {
        name: "desktop-tree: full UI Automation listing",
        claim: "parsing all 2,500 controls stays below 52 million instructions",
        ...instructions("desktop-tree"),
        max: 52_000_000,
    },
    {
        name: "desktop-scale: 4K to 1080p",
        claim: "shrinking a 4K desktop reuses identical rows",
        ...instructions("desktop-scale"),
        max: 1_020_000_000,
    },
    {
        name: "ignore-rewalk / ignore-walk",
        // Under 6% on Node 24 and 26: a repeat walk answers from the compiled matchers and the per-path cache. Ten percent
        // fails when a repeat walk starts recompiling or re-matching, which reads near 50% even with the code warm.
        claim: "a repeat workspace walk answers its ignore checks from the cache, at a tenth of the first walk or less",
        reads: ["ignore-rewalk", "ignore-walk"],
        value: ratio("ignore-rewalk", "ignore-walk"),
        max: 0.1,
    },
    {
        name: "fuzzy-typing / fuzzy-rank",
        // The same 20 keystrokes over the same 20,000 paths, through the ranker quick-open keeps and re-ranked from
        // scratch: ~65%. It was 49% until scattered matches were aligned by dynamic programming (2026-11-26, fuzzy.ts),
        // which every surviving candidate pays on each keystroke: typing went from 633 to 1,153 million instructions.
        // Seventy-five percent still fails when a keystroke goes back to scoring every path, which reads near 100%.
        claim: "quick-open's ranker scores only what the previous keystroke matched, so typing costs well under re-ranking every path",
        reads: ["fuzzy-typing", "fuzzy-rank"],
        value: ratio("fuzzy-typing", "fuzzy-rank"),
        max: 0.75,
    },
    // The two below bound a count itself, since what grows is the work for each frame and row, a little with every feature,
    // and no second scenario shows that. Each limit is about 16% above the reading of 2026-12-31. Node 24 to 26 moved these
    // counts by 6% at most and another CPU by 1%, so neither alone reaches it.
    {
        name: "transcript-fold: instructions for 14,401 frames",
        // 189 million, or 13,100 a frame. It was 165 in September.
        claim: "folding a frame into the transcript stays cheap: the daemon does it for every frame of every running turn",
        ...instructions("transcript-fold"),
        max: 220_000_000,
    },
    {
        name: "transcript-rows: instructions for 3,040 rows",
        // 320 million, or 105,000 a row. It was 261 in September.
        claim: "reading a stored transcript row back stays cheap: it is done for every row of a chat read from disk",
        ...instructions("transcript-rows"),
        max: 370_000_000,
    },
];
