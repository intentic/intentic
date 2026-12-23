import type { DecisionAnswers } from "../../engines/decision.js";
import type { RoleAsk } from "../../engines/role-answer.js";
import { sizingAsk } from "./subagent-sizing.js";

// The one question a contested placement asks: what the task will make its machine do, from the parent's own words.

const promptOf = (ask: RoleAsk<string | undefined>): string => (typeof ask.prompt === "string" ? ask.prompt : ask.prompt(Number.POSITIVE_INFINITY));

test("the task travels whole up to its cap, with its title, and the question leans heavy when in doubt", () => {
    const prompt = promptOf(sizingAsk({ prompt: "Run the vitest suite for _editor/web and fix what fails.", description: "Fix editor tests" }));
    expect(prompt).toContain("TITLE: Fix editor tests");
    expect(prompt).toContain("Run the vitest suite for _editor/web and fix what fails.");
    expect(prompt).toContain("answer heavy");
    expect(prompt).toEndWith("Answer with one word: HEAVY or LIGHT.");
    const long = promptOf(sizingAsk({ prompt: `read ${"x".repeat(5_000)}` }));
    expect(long).toContain("… (truncated)");
    expect(long).not.toContain("TITLE:");
    expect(long.length).toBeLessThan(3_000);
});

test("a decision model is put the same question, and a guess is left for the next model", () => {
    const { decision } = sizingAsk({ prompt: "List the pages that mention the old CLI name." });
    const answered = (choice: string, probability: number): DecisionAnswers => ({ size: { choice, probability } });
    expect(Object.keys(decision?.request.questions["size"]?.options ?? {})).toEqual(["heavy", "light"]);
    expect(decision?.request.state).toContain("List the pages that mention the old CLI name.");
    expect(decision?.read(answered("light", 0.97))).toBe("light");
    expect(() => decision?.read(answered("light", 0.55))).toThrow(`was 55% sure of "light", too little to act on`);
});
