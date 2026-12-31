import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliStopSentence, markJobStopped } from "./job-stop-reasons.js";

// 2026-11-17, the shinobi-society audit: capture batches Claude Code stopped at ~120 minutes ended on a bare 143.
test.each([
    [7_200_000, "Background command stopped after reaching its time limit", /^stopped by Claude Code at its background time limit after 2h 0m \(it said: "Background command/],
    [14 * 60_000 + 59_000, "stopped: memory pressure", /^stopped by Claude Code because memory was running short after 14m \(/],
    [45_000, undefined, /^stopped by Claude Code by itself \(its background time limit, about 2 hours, or memory running short\) after 45s, not by/],
])("a job the CLI stopped after %d ms saying %p names which of its limits it was", (ranMs, summary, sentence) => {
    expect(cliStopSentence(ranMs, summary)).toMatch(sentence);
});

test("the reason is written once and said once in the output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "intentic-run-stop-"));
    try {
        writeFileSync(join(dir, "out"), "frame 41\n");
        expect(await markJobStopped(dir, "first")).toBe(true);
        expect(await markJobStopped(dir, "second")).toBe(false);
        expect(readFileSync(join(dir, "stop-reason"), "utf8")).toBe("first\n");
        expect(readFileSync(join(dir, "out"), "utf8")).toBe("frame 41\n\n--- intentic: first\n");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
