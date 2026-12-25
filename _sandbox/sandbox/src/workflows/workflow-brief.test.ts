import type { WorkflowStep } from "@intentic/sandbox-contract/schemas/workflows";
import { briefForStep, type Handover, stepConversations } from "./workflow-brief.js";

const step = (id: string, over: Partial<WorkflowStep> = {}): WorkflowStep => ({
    id,
    title: id,
    goal: `${id} is done`,
    prompt: `do ${id}`,
    needs: [],
    handoff: "fresh",
    output: { kind: "claim" },
    checks: [],
    context: "fresh",
    ...over,
});

const first = (over: Partial<Handover> = {}): Handover => ({ title: "first", document: undefined, report: "I did the first bit", ...over });

test("a step with nothing above it is its prompt, or the run's request, byte for byte", () => {
    expect(briefForStep(step("only", { prompt: "merge the two branches" }), [])).toBe("merge the two branches");
    expect(briefForStep(step("only", { prompt: undefined }), [], "handle empty files")).toBe("handle empty files");
});

test("the request comes first, then what the steps before concluded, and the step's own task last", () => {
    const document = { done: true, reason: "settled", data: { note: "build" } };
    const brief = briefForStep(step("last", { needs: ["first"] }), [first(), first({ document, reportPath: "reports/first.md" })], "the ask");
    const order = ["the ask", "I did the first bit", "settled", `"note": "build"`, "`reports/first.md`", "do last"].map((said) => brief.indexOf(said));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(briefForStep(step("last", { prompt: undefined }), [first()], "the ask")).toContain("I did the first bit");
});

// Undefined: the reader stands in the same tree. Empty: nothing was committed, said so a reviewer does not go looking.
test("work on a branch is handed over as a diff from the run's own starting commit, and no work is said to be none", () => {
    const after = (over: Partial<Handover>): string => briefForStep(step("second"), [first(over)]);
    const branches = [
        { repo: "root", base: "abc123", branch: "agent/xyz" },
        { repo: "my app", base: "def456", branch: "agent/xyz" },
    ];
    expect(after({ branches })).toContain("`git diff abc123...agent/xyz`");
    expect(after({ branches })).toContain("`git -C 'my app' diff def456...agent/xyz`");
    expect(after({ branches: [] })).toContain("no committed changes");
    expect(after({ branches: [] })).not.toContain("git diff");
    expect(after({})).not.toMatch(/git diff|no committed changes/u);
});

// Ids double as branch and directory names.
test("a continued step shares its predecessor's conversation, a fresh one gets its own, and a cycle still resolves", () => {
    const carry = (id: string, need: string): WorkflowStep => step(id, { needs: [need], handoff: "continue" });
    const conversations = stepConversations("r1", [carry("later", "carry"), step("first"), carry("carry", "first"), step("apart", { needs: ["carry"] })]);
    expect(Object.fromEntries(conversations)).toEqual({ first: "wf-r1-first", carry: "wf-r1-first", later: "wf-r1-first", apart: "wf-r1-apart" });
    expect(stepConversations("r1", [carry("a", "b"), carry("b", "a")]).size).toBe(2);
});
