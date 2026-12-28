import { type Guardrails, guardrailRulesOf, GuardrailsSchema, parseGuardrailItemKey } from "../../schemas/guardrails.js";
import { GUARDRAILS_DEFAULT, itemKey, overPaymentCap, resolveGuardrail } from "../guardrails/resolve.js";

// The answer a gate gets, strongest first: the owner's item, use case, posture; then the payment cap, and outside content
// for the risky three. Each boundary is pinned by value.

const doc = (input: Partial<Guardrails>): Guardrails => GuardrailsSchema.parse(input);
const SECURE = doc({ posture: "secure" });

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

    it("reads an exact query by that one item's answer alone, and allows it without one", () => {
        const document = doc({ posture: "secure", useCases: { "outward.actions": "never" }, items: { "outward.actions:slack.*": "ask" } });
        expect(resolveGuardrail(document, "outward.actions", { item: "slack.channels.list", exact: true }).rule).toBe("allow");
        const set = doc({ items: { "outward.actions:slack.api.call": "queue" } });
        expect(resolveGuardrail(set, "outward.actions", { item: "slack.api.call", exact: true })).toEqual({ rule: "queue", source: "item" });
        // Outside content holds back no read either: only what the use case covers is one of the risky calls.
        expect(resolveGuardrail(document, "outward.actions", { item: "slack.channels.list", exact: true, tainted: true, risky: true }).rule).toBe("allow");
    });

    it("lets an agent manage the sandbox under Comfort, holds what lasts past the turn after outside content, and asks under Secure", () => {
        const lasting = { tainted: true, risky: true };
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "sandbox.manage", { tainted: true, risky: false })).toEqual({ rule: "allow", source: "posture" });
        expect(resolveGuardrail(GUARDRAILS_DEFAULT, "sandbox.manage", lasting)).toEqual({ rule: "queue", source: "outside" });
        expect(resolveGuardrail(SECURE, "sandbox.manage")).toEqual({ rule: "ask", source: "posture" });
        expect(resolveGuardrail(doc({ useCases: { "sandbox.manage": "never" } }), "sandbox.manage", lasting)).toEqual({ rule: "never", source: "useCase" });
    });

    it("queues the risky calls in a tainted Comfort turn and leaves everything else alone", () => {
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

    it("lets a computer set to allow by itself cover its deletes after outside content, and nothing wider", () => {
        const after = { tainted: true, risky: true };
        for (const useCase of ["devices.commands", "devices.admin"] as const) {
            const document = doc({ items: { [itemKey(useCase, "rog")]: "allow" } });
            expect(resolveGuardrail(document, useCase, { item: "rog", ...after })).toEqual({ rule: "allow", source: "item" });
            expect(resolveGuardrail(document, useCase, { item: "omen", ...after })).toEqual({ rule: "queue", source: "outside" });
        }
        // Its answer for plain commands is not one for a run as administrator.
        const commands = doc({ items: { "devices.commands:rog": "allow" } });
        expect(resolveGuardrail(commands, "devices.admin", { item: "rog", ...after })).toEqual({ rule: "queue", source: "outside" });
        // Allowing every computer at once names none of them.
        const all = doc({ useCases: { "devices.commands": "allow" } });
        expect(resolveGuardrail(all, "devices.commands", { item: "rog", ...after })).toEqual({ rule: "queue", source: "outside" });
        const asked = doc({ items: { "devices.commands:rog": "ask" } });
        expect(resolveGuardrail(asked, "devices.commands", { item: "rog", ...after })).toEqual({ rule: "ask", source: "item" });
    });

    it("still queues a secret or a service set to allow by itself after outside content", () => {
        const document = doc({ items: { "secrets.newHost:GITHUB_TOKEN": "allow", "outward.actions:slack.*": "allow" } });
        expect(resolveGuardrail(document, "secrets.newHost", { item: "GITHUB_TOKEN", tainted: true, risky: true })).toEqual({ rule: "queue", source: "outside" });
        expect(resolveGuardrail(document, "outward.actions", { item: "slack.post", tainted: true, risky: true })).toEqual({ rule: "queue", source: "outside" });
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

// Questions asked while the owner is away: Comfort answers them with the agent's recommendation, Secure keeps them until they are back,
// and nothing asks, since nobody is there to answer.
describe("agents.nightQuestions", () => {
    it("allows under Comfort, queues under Secure, and takes no ask", () => {
        expect(resolveGuardrail(doc({ posture: "comfort" }), "agents.nightQuestions").rule).toBe("allow");
        expect(resolveGuardrail(doc({ posture: "secure" }), "agents.nightQuestions").rule).toBe("queue");
        expect(GuardrailsSchema.safeParse({ useCases: { "agents.nightQuestions": "ask" } }).success).toBe(false);
    });
});

// What the owner's own setup starts: each wired up by hand, so no posture holds it, and one answer for all of it reaches
// every kind of trigger that has none of its own.
describe("work.starts", () => {
    it("lets the owner's own work start under both postures, and answers per kind of trigger", () => {
        for (const posture of ["comfort", "secure"] as const) {
            expect(resolveGuardrail(doc({ posture }), "work.starts", { item: "schedule" })).toEqual({ rule: "allow", source: "posture" });
        }
        const document = doc({ useCases: { "work.starts": "ask" }, items: { "work.starts:schedule": "never" } });
        expect(resolveGuardrail(document, "work.starts", { item: "schedule" })).toEqual({ rule: "never", source: "item" });
        expect(resolveGuardrail(document, "work.starts", { item: "event" })).toEqual({ rule: "ask", source: "useCase" });
    });

    // A CI runner would time out waiting for a person, so it is never asked for: all of it asking stops it instead.
    it("never holds a pipeline's gate for a person", () => {
        expect(guardrailRulesOf("work.starts", "workflow")).toEqual(["allow", "never"]);
        expect(resolveGuardrail(doc({ useCases: { "work.starts": "ask" } }), "work.starts", { item: "workflow" })).toEqual({ rule: "never", source: "useCase" });
        const refused = GuardrailsSchema.safeParse({ items: { "work.starts:workflow": "ask" } });
        expect(refused.error?.issues.map((issue) => issue.message)).toEqual(["work.starts:workflow cannot be set to ask: it takes allow, never"]);
        expect(GuardrailsSchema.safeParse({ items: { "work.starts:schedule": "ask" } }).success).toBe(true);
    });
});

describe("contacts.accept", () => {
    it("keeps another sandbox's request for the owner until they say an automation may take it", () => {
        for (const posture of ["comfort", "secure"] as const) {
            expect(resolveGuardrail(doc({ posture }), "contacts.accept").rule).toBe("ask");
        }
        expect(resolveGuardrail(doc({ posture: "secure", useCases: { "contacts.accept": "allow" } }), "contacts.accept").rule).toBe("allow");
    });
});
