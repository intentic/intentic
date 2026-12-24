import type { DecisionAnswers } from "../../engines/decision.js";
import { sizingAsk } from "./subagent-sizing.js";

test("a decision model is put the same question, and a guess is left for the next model", () => {
    const { decision } = sizingAsk({ prompt: "List the pages that mention the old CLI name." });
    const answered = (choice: string, probability: number): DecisionAnswers => ({ size: { choice, probability } });
    expect(Object.keys(decision?.request.questions["size"]?.options ?? {})).toEqual(["heavy", "light"]);
    expect(decision?.request.state).toContain("List the pages that mention the old CLI name.");
    expect(decision?.read(answered("light", 0.97))).toBe("light");
    expect(() => decision?.read(answered("light", 0.55))).toThrow(`was 55% sure of "light", too little to act on`);
});
