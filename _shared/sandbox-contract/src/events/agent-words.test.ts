import { agentWordsBody, agentWordsOf, childReportPrompt, peerMessagePrompt, unspokenPromptRow } from "./agent-words.js";
import { watchWakePrompt } from "./watch-wake.js";

const peerTitled = (title: string | undefined): string => peerMessagePrompt({ from: "sharp-shale-htw8", title, message: "the sweep is done" });
const peer = (): string => peerTitled("Bun migration");

const report = (over: Partial<Parameters<typeof childReportPrompt>[0]> = {}): string =>
    childReportPrompt({
        child: "sub-x7",
        title: "Port the parser",
        failed: false,
        report: "Ported; 12 tests pass.",
        verification: undefined,
        ...over,
    });

describe("another agent's words", () => {
    // Composer and parser must stay one piece of knowledge.
    it("round-trips a peer's message back to its sender", () => {
        const prompt = peer();
        expect(agentWordsOf(prompt)).toEqual({ kind: "peer", from: "sharp-shale-htw8", title: "Bun migration", sent: prompt });
    });

    // 2026-10-17: a child its parent cancelled was reported to it as finished.
    it("says a stopped child was stopped, and still reads it back as a child's report", () => {
        expect(report({ stopped: true }).split("\n", 1)[0]).toMatch(/ was stopped\.$/u);
        expect(agentWordsOf(report({ stopped: true }))).toMatchObject({ kind: "child", stopped: true });
        expect(agentWordsOf(report()) ?? {}).not.toHaveProperty("stopped");
        // 2026-12-28: the prompt said so, and the row over it still said "finished".
        expect(unspokenPromptRow(report({ stopped: true }))?.text).toBe('Subagent "Port the parser" (sub-x7) was stopped.');
        expect(agentWordsOf(report({ stopped: true, review: "review" }))).toMatchObject({ review: "review", stopped: true });
    });

    it("round-trips a child's report, finished or failed", () => {
        expect(agentWordsOf(report())).toMatchObject({ kind: "child", from: "sub-x7", title: "Port the parser" });
        expect(agentWordsOf(report()) ?? {}).not.toHaveProperty("failed");
        expect(agentWordsOf(report({ failed: true }))).toMatchObject({ kind: "child", failed: true });
    });

    // 2026-10-28: an orchestrator guessed from a container hostname whether its children had run on the machine it named.
    it("says which runner a child ran on, and reads it back", () => {
        expect(report({ machine: "omen" }).split("\n")[1]).toBe("It ran on the runner `omen`, not this sandbox.");
        expect(agentWordsOf(report({ machine: "omen" }))).toMatchObject({ kind: "child", machine: "omen" });
        expect(agentWordsOf(report()) ?? {}).not.toHaveProperty("machine");
    });

    it("reads a sender with no title, and a title that tried to break its line", () => {
        expect(agentWordsOf(peerTitled(undefined))).toMatchObject({ kind: "peer", from: "sharp-shale-htw8" });
        expect(agentWordsOf(peerTitled(undefined)) ?? {}).not.toHaveProperty("title");
        expect(agentWordsOf(peerTitled("two\nlines"))).toMatchObject({ title: "two lines" });
    });

    // A stored transcript keeps the opening its reports were written with; it still reads as a subagent's report.
    it("still reads a report stored under the opening it had before", () => {
        const stored = report().replace("Report from a subagent you started: ", "Report from a child agent you started: ");
        expect(stored.startsWith("Report from a child agent you started: ")).toBe(true);
        expect(agentWordsOf(stored)).toMatchObject({ kind: "child", from: "sub-x7", title: "Port the parser" });
    });

    it("hands back what the other agent said, without the lines the sandbox wraps it in", () => {
        expect(agentWordsBody(peer())).toEqual({ said: "the sweep is done" });
        const multi = report({ report: "Ported.\n\n- 12 tests pass\n- 1 skipped", machine: "omen", landing: "Held off your checkout." });
        expect(agentWordsBody(multi)).toEqual({ said: "Ported.\n\n- 12 tests pass\n- 1 skipped" });
        expect(agentWordsBody(report({ result: { json: '{"ok":true}' } }))?.said).toContain('{"ok":true}');
    });

    it("reads a child's verification state, and says nothing where it carried none", () => {
        expect(agentWordsBody(report({ verification: { state: "failing", check: "pnpm test" } }))).toMatchObject({ verification: "failing" });
        expect(agentWordsBody(report({ verification: { state: "no-code" } }))).toMatchObject({ verification: "no-code" });
        expect(agentWordsBody(report()) ?? {}).not.toHaveProperty("verification");
    });

    it("says a report a child ended without as nothing, and answers no other prompt", () => {
        expect(agentWordsBody(report({ report: "  " }))).toEqual({ said: "" });
        expect(agentWordsBody("fix the bug\n\nplease\n\nnow")).toBeUndefined();
    });

    it("answers for wakes and other agents' words alike, and for nothing else", () => {
        const wake = watchWakePrompt({ outcome: "met", id: "watch-k3f9", note: "CI", elapsed: "3m", command: "true", exitCode: 0, output: "" });
        expect(unspokenPromptRow(wake)?.watchWake?.outcome).toBe("met");
        expect(unspokenPromptRow(peer())?.agentWords?.kind).toBe("peer");
        expect(unspokenPromptRow("fix the bug")).toBeUndefined();
    });
});
