import { withStderrTail } from "../../../engines/failure-sentences.js";
import { cliStderr } from "./claude-code-stderr.js";

// What the runner folded in while it kept every character the CLI said: the whole stream, trimmed, cut to its last 2000.
const wholeStreamFailure = (reason: string, said: string): string => withStderrTail(reason, said.trim().slice(-2000));

const REASON = "Claude Code process exited with code 1";

// Uneven pieces, cut mid-line and through surrogate pairs, the way a pipe hands a long stream over.
const piecesOf = (said: string): string[] => {
    const pieces: string[] = [];
    for (let at = 0, size = 1; at < said.length; at += size, size = ((size * 7 + 13) % 4093) + 1) {
        pieces.push(said.slice(at, at + size));
    }
    return pieces;
};

test("a CLI that talks all turn is kept as a bounded tail, and its failure reads as it did off the whole stream", () => {
    const lines = Array.from({ length: 40_000 }, (_, at) => `[${String(at)}] retrying request é😀 ${"·".repeat(at % 97)}\n`);
    const said = `${lines.join("")}Error: 401 invalid x-api-key\n\n  \n`;
    const stderr = cliStderr();
    let mostKept = 0;

    for (const piece of piecesOf(said)) {
        stderr.append(piece);
        mostKept = Math.max(mostKept, stderr.text().length);
    }

    expect(said.length).toBeGreaterThan(3_000_000);
    expect(mostKept).toBeLessThanOrEqual(4_000);
    expect(stderr.failure(REASON)).toBe(wholeStreamFailure(REASON, said));
    expect(stderr.failure(REASON)).toMatch(/\. stderr: .*Error: 401 invalid x-api-key$/su);
});

test("a short or silent stream folds in exactly what it said", () => {
    const quiet = cliStderr();
    expect(quiet.failure(REASON)).toBe(REASON);

    const brief = cliStderr();
    brief.append("\n  warn: config not found\n");
    expect(brief.failure(REASON)).toBe(wholeStreamFailure(REASON, "\n  warn: config not found\n"));
});
