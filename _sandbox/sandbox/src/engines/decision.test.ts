import { type DecisionQuestion, decisionPrompt, decisionReply, sureChoice } from "./decision.js";
import { readRoleAnswer, UnusableAnswerError } from "./role-answer.js";

const TEAM: DecisionQuestion = { instructions: "Which team owns this?", options: { billing: "Invoices and payments", web: null } };

test("an answer is taken only where the model is sure of it, and a question left unanswered is no answer", () => {
    expect(sureChoice({ team: { choice: "billing", probability: 0.6 } }, "team")).toBe("billing");
    expect(() => sureChoice({ team: { choice: "billing", probability: 0.59 } }, "team")).toThrow(UnusableAnswerError);
    expect(() => sureChoice({}, "team")).toThrow(`gave no answer to "team"`);
});

test("a model that writes text is asked the same question in words, and answers with the option's name", () => {
    expect(decisionPrompt("The invoice totals are off.", TEAM)).toBe(
        ["Which team owns this?", "", "BILLING: Invoices and payments", "WEB", "", "The invoice totals are off.", "", "Answer with one word: BILLING or WEB."].join("\n"),
    );
    const answer = decisionReply(TEAM);
    expect(readRoleAnswer(answer, "**Billing**, since it mentions invoices")).toBe("billing");
    expect(readRoleAnswer(answer, "web")).toBe("web");
    expect(() => readRoleAnswer(answer, "I think billing")).toThrow("did not open with BILLING or WEB");
});
