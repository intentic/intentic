import type { Need } from "../../schemas/needs.js";
import type { GateCard } from "../../schemas/queued-need.js";
import type { AgentReply } from "../../schemas/providers/plan-limits.js";
import { gateAskOn, gateCardOf, gateRowOf, needAnswerOf, settledCardFrames, withGateNeed } from "../guardrails/gate-card.js";

const PERMISSION: GateCard = { kind: "permission", requestId: "", toolName: "Bash", title: "Run it?" };
const QUESTION: GateCard = {
    kind: "question",
    requestId: "",
    questions: [{ question: "Remove it?", header: "Sandbox", multiSelect: false, options: [{ label: "Remove", description: "" }, { label: "Keep it", description: "" }] }],
};

const ask = (card: GateCard, over: Partial<Need> = {}): Need => ({
    id: "need-abcde",
    conversationId: "conv-1",
    subject: {
        kind: "asked",
        gate: "command",
        key: "k",
        source: "posture",
        standing: "any",
        words: { doing: "running this", notYet: "It has not run yet", again: "Run it again.", declinedSo: "it did not run" },
        card,
    },
    title: "Run it?",
    status: "open",
    createdAt: 1,
    updatedAt: 1,
    ...over,
});

const permission = (reply: Omit<Extract<AgentReply, { kind: "permission" }>, "kind" | "requestId">): AgentReply => ({ kind: "permission", requestId: "need-abcde", ...reply });
const picked = (...picks: string[]): AgentReply => ({ kind: "question", requestId: "need-abcde", answers: { "Remove it?": picks } });

test.each<[string, GateCard, AgentReply, ReturnType<typeof needAnswerOf>]>([
    ["once", PERMISSION, permission({ decision: "once" }), { kind: "approve" }],
    ["always", PERMISSION, permission({ decision: "always" }), { kind: "approve", reach: "always" }],
    ["always, kept", PERMISSION, permission({ decision: "always", keep: true }), { kind: "approve", reach: "keep" }],
    ["everything", PERMISSION, permission({ decision: "everything" }), { kind: "approve", reach: "everything" }],
    ["no, with a note", PERMISSION, permission({ decision: "deny", feedback: " Use the cache. " }), { kind: "decline", note: "Use the cache." }],
    ["the yes option", QUESTION, picked("Remove"), { kind: "approve" }],
    ["the no option", QUESTION, picked("Keep it"), { kind: "decline" }],
    ["words typed instead", QUESTION, picked("Remove the other one"), { kind: "decline", note: "Remove the other one" }],
    ["a dismissal", QUESTION, { kind: "question", requestId: "need-abcde", cancelled: true }, { kind: "decline" }],
    ["a reply to a card of another kind", QUESTION, permission({ decision: "once" }), undefined],
])("a reply to a gate's card answers its need: %s", (_name, card, reply, answer) => {
    expect(needAnswerOf(card, reply)).toEqual(answer);
});

test("a need's card is drawn under the need's own id, and a card so drawn names the need while it waits", () => {
    const need = ask(PERMISSION);
    expect(gateCardOf(need)).toEqual({ ...PERMISSION, requestId: "need-abcde" });
    const row = gateRowOf(need);
    expect(row).toMatchObject({ permission: { requestId: "need-abcde", status: "pending" } });
    expect(gateAskOn(row ?? {})).toBe("need-abcde");
    // A card a runtime blocks on is no gate's.
    expect(gateAskOn({ permission: { requestId: "0c5e", status: "pending", toolName: "Bash" } })).toBeUndefined();
});

test("a recorded card reads as its need ended, and as cancelled once nobody's answer can be known", () => {
    const row = { ...gateRowOf(ask(PERMISSION)), role: "assistant" as const, text: "kept" };
    const declined = ask(PERMISSION, { status: "declined", outcome: "They said: Use the cache." });
    expect(settledCardFrames(ask(PERMISSION))).toEqual([]);
    expect(withGateNeed(row, ask(PERMISSION))).toEqual(row);
    expect(withGateNeed(row, ask(PERMISSION, { status: "met" }))).toMatchObject({ text: "kept", permission: { status: "allowed" } });
    expect(withGateNeed(row, declined)).toMatchObject({ permission: { status: "denied" } });
    expect(gateAskOn(withGateNeed(row, declined))).toBeUndefined();
    expect(withGateNeed(row, ask(PERMISSION, { status: "cancelled" }))).toMatchObject({ permission: { status: "cancelled" } });
    expect(withGateNeed(row, undefined)).toMatchObject({ permission: { status: "cancelled" } });
});
