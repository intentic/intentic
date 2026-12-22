import { GUARDRAIL_RULES, type Guardrails, GuardrailsSchema, parseGuardrailItemKey } from "../../schemas/guardrails.js";
import { effectiveGuardrails, GUARDRAILS_DEFAULT, itemKey, overPaymentCap, resolveGuardrail, ruleRank, stricter } from "../guardrails/resolve.js";

// The answer a gate gets, strongest first: the owner's item, use case, posture; then the payment cap, a legacy rule that
// may only tighten, and outside content for the risky three. Each boundary is pinned by value.

const doc = (input: Partial<Guardrails>): Guardrails => GuardrailsSchema.parse(input);
const SECURE = doc({ posture: "secure" });

describe("ruleRank and stricter", () => {
    it("orders allow < queue < ask < never, and keeps the first on a tie", () => {
        expect(GUARDRAIL_RULES.map((rule) => ruleRank(rule))).toEqual([0, 1, 2, 3]);
        expect(GUARDRAIL_RULES).toEqual(["allow", "queue", "ask", "never"]);
        expect(stricter("allow", "queue")).toBe("queue");
        expect(stricter("never", "ask")).toBe("never");
        expect(stricter("ask", "ask")).toBe("ask");
    });
});

describe("resolveGuardrail", () => {
    it("reads a missing document as Comfort with no overrides and a cap of 10", () => {
        expect(GUARDRAILS_DEFAULT).toEqual({ posture: "comfort", useCases: {}, items: {}, paymentCapUsd: "10" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "devices.commands")).toEqual({ rule: "allow", source: "posture" });
        expect(resolveGuardrail(SECURE, "devices.commands")).toEqual({ rule: "ask", source: "posture" });
        expect(resolveGuardrail(SECURE, "outward.actions")).toEqual({ rule: "queue", source: "posture" });
    });

    it("lets the item win over the use case, and the use case over the posture", () => {
        const document = doc({ posture: "secure", useCases: { "devices.commands": "allow" }, items: { [itemKey("devices.commands", "rog")]: "ask" } });
        expect(resolveGuardrail(document, "devices.commands", { item: "rog" })).toEqual({ rule: "ask", source: "item" });
        expect(resolveGuardrail(document, "devices.commands", { item: "omen" })).toEqual({ rule: "allow", source: "useCase" });
        expect(resolveGuardrail(document, "devices.commands")).toEqual({ rule: "allow", source: "useCase" });
        expect(resolveGuardrail(document, "devices.admin", { item: "rog" })).toEqual({ rule: "ask", source: "posture" });
    });

    it("falls back from an outward action's own key to its provider's wildcard", () => {
        const document = doc({ items: { "outward.actions:slack.*": "queue", "outward.actions:slack.post": "never" } });
        expect(resolveGuardrail(document, "outward.actions", { item: "slack.post" })).toEqual({ rule: "never", source: "item" });
        expect(resolveGuardrail(document, "outward.actions", { item: "slack.react" })).toEqual({ rule: "queue", source: "item" });
        expect(resolveGuardrail(document, "outward.actions", { item: "discord.post" })).toEqual({ rule: "allow", source: "posture" });
    });

    it("lets a legacy rule tighten and never loosen", () => {
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "outward.actions", { legacy: "ask" })).toEqual({ rule: "ask", source: "legacy" });
        expect(resolveGuardrail(SECURE, "outward.actions", { legacy: "allow" })).toEqual({ rule: "queue", source: "posture" });
        expect(resolveGuardrail(SECURE, "devices.commands", { legacy: "ask" })).toEqual({ rule: "ask", source: "posture" });
        const allowed = doc({ posture: "secure", items: { "outward.actions:slack.*": "allow" } });
        expect(resolveGuardrail(allowed, "outward.actions", { item: "slack.post", legacy: "never" })).toEqual({ rule: "never", source: "legacy" });
    });

    it("queues the risky three in a tainted Comfort turn and leaves everything else alone", () => {
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "outward.actions", { tainted: true, risky: true })).toEqual({ rule: "queue", source: "outside" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "outward.actions", { tainted: false, risky: true })).toEqual({ rule: "allow", source: "posture" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "outward.actions", { tainted: true, risky: false })).toEqual({ rule: "allow", source: "posture" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "devices.commands", { tainted: true })).toEqual({ rule: "allow", source: "posture" });
    });

    it("asks for a tainted secret under Secure, and never loosens a stricter answer to outside's", () => {
        expect(resolveGuardrail(SECURE, "secrets.newHost", { item: "GITHUB_TOKEN", tainted: true, risky: true })).toEqual({ rule: "ask", source: "posture" });
        const never = doc({ items: { "secrets.newHost:GITHUB_TOKEN": "never" } });
        expect(resolveGuardrail(never, "secrets.newHost", { item: "GITHUB_TOKEN", tainted: true, risky: true })).toEqual({ rule: "never", source: "item" });
        const open = doc({ posture: "secure", useCases: { "outside.risky": "allow", "secrets.newHost": "allow" } });
        expect(resolveGuardrail(open, "secrets.newHost", { tainted: true, risky: true })).toEqual({ rule: "allow", source: "useCase" });
        const strict = doc({ useCases: { "outside.risky": "ask" } });
        expect(resolveGuardrail(strict, "secrets.newHost", { tainted: true, risky: true })).toEqual({ rule: "ask", source: "outside" });
    });

    it("lets payments through up to the cap and queues one above it or with no amount", () => {
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "payments", { amountUsd: "10" })).toEqual({ rule: "allow", source: "posture" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "payments", { amountUsd: "10.000001" })).toEqual({ rule: "queue", source: "cap" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "payments")).toEqual({ rule: "queue", source: "cap" });
        expect(resolveGuardrail(doc({ paymentCapUsd: "0.25" }), "payments", { amountUsd: "0.3" })).toEqual({ rule: "queue", source: "cap" });
        expect(resolveGuardrail(SECURE, "payments", { amountUsd: "0.01" })).toEqual({ rule: "ask", source: "posture" });
        expect(overPaymentCap({ paymentCapUsd: "10" }, "9.999999")).toBe(false);
        expect(overPaymentCap({ paymentCapUsd: "10" }, "1e3")).toBe(true);
    });

    it("never reads an override the use case does not take as looser than written", () => {
        // Assembled by hand, past the schema: queue on a use case with no queue reads as its next stricter answer.
        const handMade: Guardrails = { ...GUARDRAILS_DEFAULT, useCases: { "devices.commands": "queue", "outside.risky": "never" } };
        expect(resolveGuardrail(handMade, "devices.commands")).toEqual({ rule: "ask", source: "useCase" });
        expect(resolveGuardrail(handMade, "outside.risky")).toEqual({ rule: "ask", source: "useCase" });
    });
});

describe("GuardrailsSchema", () => {
    it("refuses an override its use case does not take", () => {
        const result = GuardrailsSchema.safeParse({ useCases: { "sandbox.commands": "queue" } });
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => issue.message)).toEqual(["sandbox.commands cannot be set to queue: it takes allow, ask"]);
        expect(GuardrailsSchema.safeParse({ items: { "devices.commands:rog": "never" } }).success).toBe(false);
    });

    it("refuses an item key with no use case, an unknown one, or one set only as a whole", () => {
        for (const key of ["rog", "devices.typo:rog", "payments:card", "devices.commands:"]) {
            expect(GuardrailsSchema.safeParse({ items: { [key]: "allow" } }).success).toBe(false);
        }
        expect(GuardrailsSchema.safeParse({ items: { "secrets.newHost:github/token": "queue" } }).success).toBe(true);
        expect(parseGuardrailItemKey("outward.actions:slack.*")).toEqual({ useCase: "outward.actions", item: "slack.*" });
    });

    it("refuses an unknown use case, posture or a cap that is not a decimal amount", () => {
        expect(GuardrailsSchema.safeParse({ useCases: { "sandbox.typo": "allow" } }).success).toBe(false);
        expect(GuardrailsSchema.safeParse({ posture: "lax" }).success).toBe(false);
        expect(GuardrailsSchema.safeParse({ paymentCapUsd: "-1" }).success).toBe(false);
        expect(GuardrailsSchema.safeParse({ paymentCapUsd: "12.50" }).success).toBe(true);
    });
});

describe("effectiveGuardrails", () => {
    it("lists every use case once, in the table's order, with where its answer came from", () => {
        const listed = effectiveGuardrails(doc({ posture: "secure", useCases: { payments: "never" } }));
        expect(listed).toHaveLength(17);
        expect(listed[0]).toEqual({ useCase: "sandbox.commands", rule: "ask", source: "posture" });
        expect(listed.at(-1)).toEqual({ useCase: "payments", rule: "never", source: "useCase" });
    });
});

// Questions asked while the owner is away: Comfort answers them with the agent's recommendation, Secure keeps them until they are back,
// and nothing asks, since nobody is there to answer.
describe("agents.nightQuestions", () => {
    it("allows under Comfort, queues under Secure, and takes no ask", () => {
        expect(resolveGuardrail(doc({ posture: "comfort" }), "agents.nightQuestions").rule).toBe("allow");
        expect(resolveGuardrail(doc({ posture: "secure" }), "agents.nightQuestions").rule).toBe("queue");
        expect(GuardrailsSchema.safeParse({ useCases: { "agents.nightQuestions": "ask" } }).success).toBe(false);
    });
});
