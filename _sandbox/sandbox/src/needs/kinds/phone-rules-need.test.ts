import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { type PhoneRule, PhoneRuleSchema } from "@intentic/sandbox-contract/schemas/phone-rules";
import { PhoneRulesRefused } from "../../phones/rules/phone-refusal.js";
import type { PhoneRules } from "../../phones/rules/phone-rules.js";
import { phoneRulesNeed } from "./phone-rules-need.js";

// An agent's change to a phone's rules past what it may do alone: a card only whoever manages the phone answers, over
// exactly the rules it showed.

const BEFORE: PhoneRule = PhoneRuleSchema.parse({ id: "feed", kind: "limit", apps: { except: [] }, minutes: 60 });
const AFTER: PhoneRule = PhoneRuleSchema.parse({ id: "feed", kind: "limit", apps: { except: [] }, minutes: 90 });

const context = { conversationId: "home-sam", standing: undefined };
const ask = { kind: "phone-rules" as const, phone: "pixel", rules: [AFTER] };

const harness = (proposed: Awaited<ReturnType<PhoneRules["propose"]>> = { outcome: "ask", before: [BEFORE], device: "Google Pixel 9" }) => {
    const replaced: (readonly PhoneRule[])[][] = [];
    const kind = phoneRulesNeed({
        phoneRules: {
            propose: async () => proposed,
            replaceRules: async (_phone, before, rules) => {
                if (replaced.length > 0) {
                    throw new PhoneRulesRefused("stale", "The phone's rules were changed since this was asked: look at them again.");
                }
                replaced.push([before, rules]);
            },
        },
        mayAsk: async (_conversation, phone) => phone === "pixel",
    });
    return { kind, replaced };
};

const need: Need = { id: "need-1", conversationId: "home-sam", subject: { kind: "phone-rules", phone: "pixel", rules: [AFTER], before: [BEFORE] }, title: "", status: "open", createdAt: 1, updatedAt: 1 };

test("a change the agent may not make is a card showing what would change", async () => {
    expect(await harness().kind.resolve(ask, context)).toEqual({
        kind: "raise",
        title: "Change the rules on pixel",
        subject: { kind: "phone-rules", phone: "pixel", rules: [AFTER], before: [BEFORE], device: "Google Pixel 9" },
    });
});

test("one it may make, or that changes nothing, raises none", async () => {
    expect(await harness({ outcome: "made" }).kind.resolve(ask, context)).toMatchObject({ kind: "met" });
    expect(await harness({ outcome: "same" }).kind.resolve(ask, context)).toMatchObject({ kind: "met" });
});

test("a phone its people may not see is no phone, and a refused change says why", async () => {
    expect(await harness().kind.resolve({ ...ask, phone: "tablet" }, context)).toMatchObject({ kind: "refused", code: "missing" });
    const kind = phoneRulesNeed({
        phoneRules: { propose: () => Promise.reject(new PhoneRulesRefused("invalid", "A phone holds 60 rules at most.")), replaceRules: async () => undefined },
        mayAsk: async () => true,
    });
    expect(await kind.resolve(ask, context)).toMatchObject({ kind: "refused", message: "Nothing was asked: A phone holds 60 rules at most." });
});

test("only whoever manages the phone answers: not the person talking to the agent, not a machine, not a guardrail", async () => {
    const { kind } = harness();
    expect(await kind.mayAnswer?.(need, { email: "pat@example.com", maintainer: true })).toBeUndefined();
    expect(await kind.mayAnswer?.(need, { email: "sam@example.com" })).toContain("manages the phone");
    expect(await kind.mayAnswer?.(need, { email: undefined, guardrails: true })).toContain("manages the phone");
});

test("a yes writes the rules the card showed over the ones it showed them against, once", async () => {
    const { kind, replaced } = harness();
    const by = { email: "pat@example.com", maintainer: true } as const;
    expect(await kind.answer(need, { kind: "approve" }, by)).toMatchObject({ status: "met" });
    expect(replaced).toEqual([[[BEFORE], [AFTER]]]);
    expect(await kind.answer(need, { kind: "approve" }, by)).toEqual({ refused: "The phone's rules were changed since this was asked: look at them again." });
});
