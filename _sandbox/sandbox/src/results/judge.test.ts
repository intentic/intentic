import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { readRoleAnswer, UnusableAnswerError } from "../engines/role-answer.js";
import { dossierOf } from "./dossier.js";
import { JUDGE_ANSWER, judgePrompt } from "./judge.js";
import { speaksOfSkill } from "./persons-work.js";

const person = (text: string, more: Partial<TranscriptRow> = {}): TranscriptRow => ({ role: "user", text, speaker: { kind: "person", email: "ada@example.com" }, ...more });
const agent = (text: string): TranscriptRow => ({ role: "assistant", text });

test("the judge reads each round as the person's words, the agent's longest reply and its last", () => {
    const rows = [person("Make the panel narrower"), agent("Looking."), agent("The panel is 280 pixels wide now, checked on a phone too."), agent("Done."), person("Still too wide")];
    expect(dossierOf(rows, [])).toBe(
        "PERSON: Make the panel narrower\n\nAGENT: The panel is 280 pixels wide now, checked on a phone too.\n\nAGENT, LAST WORDS: Done.\n\nPERSON: Still too wide",
    );
});

test("nothing the sandbox or another agent wrote counts as the person's, and a conversation without a person's word is no work", () => {
    const rows = [person("Checks failed, fix them", { errand: "verify-nudge" }), { role: "user" as const, text: "report", speaker: { kind: "agent" as const, conversationId: "c2" } }, agent("Fixed.")];
    expect(dossierOf(rows, [])).toBeUndefined();
});

test("what the agent says of skills is taken out, so the judge cannot tell the halves of a test apart", () => {
    const rows = [person("Redo the list"), agent("The house-ui skill is held out of this conversation. The list has one column now.\nWithout house ui I went by the neighbouring view. It scrolls.")];
    expect(dossierOf(rows, ["house-ui"])).toBe("PERSON: Redo the list\n\nAGENT: The list has one column now.\nIt scrolls.");
});

test("a long conversation keeps how it opened and how it ended", () => {
    const rows = Array.from({ length: 30 }, (_, n) => [person(`ask ${n}`), agent(`answer ${n}`)]).flat();
    const work = dossierOf(rows, []) ?? "";
    expect(work.startsWith("PERSON: ask 0")).toBe(true);
    expect(work.endsWith("AGENT: answer 29")).toBe(true);
    expect(work).toContain("(some rounds left out)");
    expect(work).not.toContain("ask 12");
});

test("the prompt says what was opened elsewhere, and nothing where nothing was", () => {
    expect(judgePrompt("PERSON: go", ["the panel is broken again"])).toContain("ELSEWHERE:\n- the panel is broken again\n");
    expect(judgePrompt("PERSON: go", [])).toContain("ELSEWHERE:\nnothing\n");
});

test.each([
    ["corrected\ncorrections: 2\nwhy: They wrote 'still too wide'.", { result: "corrected", corrections: 2, why: "They wrote 'still too wide'." }],
    ["**right**\n**corrections:** 0\n**why:** Nothing said after.", { result: "right", corrections: 0, why: "Nothing said after." }],
    ["Failed", { result: "failed", corrections: 0, why: "" }],
] as const)("%j is read as its three lines", (reply, read) => {
    expect(readRoleAnswer(JUDGE_ANSWER, reply)).toEqual(read);
});

test("a reply that opens on none of the four words is not used", () => {
    expect(() => readRoleAnswer(JUDGE_ANSWER, "The work rightly turned out well.")).toThrow(UnusableAnswerError);
});

test.each([
    ["use house-ui for this", "house-ui", true],
    ["what does House UI say about margins", "house-ui", true],
    ["/motion make it calmer", "motion", true],
    ["the motion of the drawer is choppy", "motion", false],
    ["read src/motion/drawer.ts", "motion", false],
    ["did you load your skills?", "motion", true],
    ["the warehouse-ui is slow", "house-ui", false],
])("whether %j speaks of the skill %s: %s", (words, skill, speaks) => {
    expect(speaksOfSkill(words, skill)).toBe(speaks);
});
