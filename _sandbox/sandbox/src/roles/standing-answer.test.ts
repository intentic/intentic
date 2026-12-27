import { type Grant, grantId } from "../grants/grants.js";
import { autoApproveOf, standingAnswers } from "./standing-answer.js";

// What answers a permission card without a person: "allow everything" for its own conversation's routine cards, the
// auto-approve mark for every card of the conversation marked and of each conversation it started, hard rules included.

const given = (kind: "auto-approve" | "everything", conversationId: string): Grant => ({ kind, conversationId, what: "", id: grantId({ kind, conversationId }), at: 1 });

// parent → child → grandchild, and a loop in the records that must not hold a card.
const PARENTS = new Map([
    ["child", "parent"],
    ["grandchild", "child"],
    ["loop-a", "loop-b"],
    ["loop-b", "loop-a"],
]);
const parentOf = (id: string): string | undefined => PARENTS.get(id);

test("the mark reaches the conversation marked and every one it started, down any depth, and nothing above it", () => {
    const marked = (id: string): boolean => id === "child";
    expect(autoApproveOf(marked, parentOf, "child")).toBe("own");
    expect(autoApproveOf(marked, parentOf, "grandchild")).toBe("inherited");
    expect(autoApproveOf(marked, parentOf, "parent")).toBeUndefined();
    expect(autoApproveOf(marked, parentOf, "loop-a")).toBeUndefined();
});

test("allow everything answers its own conversation's routine cards only; the mark answers hard rules, and reaches down", () => {
    const grants = [given("auto-approve", "parent"), given("everything", "other")];
    expect(standingAnswers(grants, parentOf, "other", false)).toBe(true);
    expect(standingAnswers(grants, parentOf, "other", true)).toBe(false);
    expect(standingAnswers(grants, parentOf, "parent", true)).toBe(true);
    expect(standingAnswers(grants, parentOf, "grandchild", true)).toBe(true);
    // Everything stays where it was given: a conversation the allowed one started still asks.
    expect(standingAnswers([given("everything", "parent")], parentOf, "child", false)).toBe(false);
    expect(standingAnswers([], parentOf, "parent", false)).toBe(false);
});
