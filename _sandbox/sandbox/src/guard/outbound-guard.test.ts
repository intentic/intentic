import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { waitFor } from "@intentic/testing/bun";
import type { DeclaredCommand } from "../activity/outbound.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { createHeldCards } from "./held-cards.js";
import { createOutwardGate, legacyActionRule, outboundCallOf, type OutwardAsk, outwardRule } from "./outbound-guard.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint } from "./turn-taint.js";

// What an enabled WhatsApp extension declares of its `whatsapp` tool (its manifest's `commandActions`).
const WHATSAPP: readonly DeclaredCommand[] = [
    { provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"], channel: { arg: 0 }, content: { arg: 1, rest: true } },
    { provider: "whatsapp", action: "reaction.add", command: ["whatsapp", "react"], channel: { arg: 0 } },
];
const SEND = `whatsapp send 4915112345678 deploy is out`;

describe("which command is an outward action", () => {
    test("a declared command classifies; one no enabled extension declares does not", () => {
        expect(outboundCallOf(SEND, WHATSAPP)).toMatchObject({ provider: "whatsapp", type: "message.send" });
        expect(outboundCallOf("ls -la", WHATSAPP)).toBeUndefined();
        expect(outboundCallOf(SEND, [])).toBeUndefined();
    });

    test("a command the card's backend gates is left to the outward-action door", () => {
        const backend: readonly DeclaredCommand[] = WHATSAPP.map((entry) => ({ ...entry, gatedBy: "backend" }));
        expect(outboundCallOf(SEND, backend)).toBeUndefined();
        // The deprecated `selfGated` reads the same.
        expect(outboundCallOf(SEND, WHATSAPP.map((entry) => ({ ...entry, selfGated: true })))).toBeUndefined();
    });
});

// The owner's guardrail for `outward.actions` (docs/architecture/guardrails.md): the item `<provider>.<type>`, then
// `<provider>.*`, then the use case and the posture; a settings.json `actionRules` key only ever tightens it; outside
// content answers no looser than `outside.risky`.
describe("the outward rule", () => {
    const SLACK_SEND = { provider: "slack", type: "message.send" };

    test("Comfort lets an outward action go, and Secure queues it", () => {
        expect(outwardRule(guardrailsAt(), SLACK_SEND, {}, false)).toEqual({ rule: "allow", source: "posture" });
        expect(outwardRule(guardrailsAt({ posture: "secure" }), SLACK_SEND, {}, false)).toEqual({ rule: "queue", source: "posture" });
    });

    test("the exact item beats the provider's wildcard, which beats the use case", () => {
        const guardrails = guardrailsAt({
            useCases: { "outward.actions": "queue" },
            items: { "outward.actions:slack.*": "never", "outward.actions:slack.message.send": "allow" },
        });
        expect(outwardRule(guardrails, SLACK_SEND, {}, false)).toEqual({ rule: "allow", source: "item" });
        expect(outwardRule(guardrails, { provider: "slack", type: "message.edit" }, {}, false)).toEqual({ rule: "never", source: "item" });
        expect(outwardRule(guardrails, { provider: "discord", type: "message.send" }, {}, false)).toEqual({ rule: "queue", source: "useCase" });
    });

    test("a settings.json action rule only tightens: deny is never, hold is queue, and allow loosens nothing", () => {
        expect(legacyActionRule({ "slack.*": "hold" }, SLACK_SEND)).toBe("queue");
        expect(legacyActionRule({ "slack.message.send": "deny", "slack.*": "allow" }, SLACK_SEND)).toBe("never");
        expect(legacyActionRule({ "slack.message.send": "allow" }, SLACK_SEND)).toBeUndefined();
        expect(outwardRule(guardrailsAt(), SLACK_SEND, { "slack.message.send": "hold" }, false)).toEqual({ rule: "queue", source: "legacy" });
        expect(outwardRule(guardrailsAt({ posture: "secure" }), SLACK_SEND, { "slack.message.send": "allow" }, false)).toEqual({ rule: "queue", source: "posture" });
    });

    test("under Comfort a turn that took in outside content queues it", () => {
        expect(outwardRule(guardrailsAt(), SLACK_SEND, {}, true)).toEqual({ rule: "queue", source: "outside" });
        // The owner's never stays never.
        expect(outwardRule(guardrailsAt({ items: { "outward.actions:slack.*": "never" } }), SLACK_SEND, {}, true).rule).toBe("never");
    });
});

describe("the outward gate", () => {
    const actors = memoryFleet().conversations;
    const cards = parkedCards(actors);
    const frames: AgentEvent[] = [];
    let woken: string[] = [];
    const held = createHeldCards(async (_conversationId, prompt) => void woken.push(prompt));
    const gateUnder = (document: Partial<Guardrails>, actionRules: Record<string, "allow" | "hold" | "deny"> = {}) =>
        createOutwardGate({
            guardrails: guardrailsAt(document),
            actionRules: async () => actionRules,
            cards: {
                cards,
                liveRun: (conversationId) => (conversationId === undefined ? undefined : { conversationId, push: (event) => frames.push(event) }),
                observe: () => {},
                awaiting: () => {},
            },
            hold: { held, finished: () => undefined },
        });
    const ask = (over: Partial<OutwardAsk> = {}): OutwardAsk => ({ provider: "whatsapp", type: "message.send", conversationId: "conv-out", call: SEND, ...over });
    const offered = () => frames.filter((frame) => frame.kind === "permission");

    beforeEach(() => {
        frames.length = 0;
        woken = [];
    });
    afterEach(() => {
        clearTurnTaint("conv-out");
    });

    test("Comfort sends it without a card", async () => {
        expect(await gateUnder({}).check(ask())).toEqual({ allow: true });
        expect(offered()).toEqual([]);
    });

    test("Secure queues it: the card goes up, the call answers at once that nothing was sent, and a yes lets the same call go", async () => {
        const gate = gateUnder({ posture: "secure" });
        const first = await gate.check(ask());
        expect(first).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner: the owner's guardrails hold outward actions like it") });
        expect(offered()).toHaveLength(1);
        const card = offered()[0];
        if (card?.kind !== "permission") {
            throw new Error("no card");
        }
        expect(card).toMatchObject({ toolName: "whatsapp.message.send", title: "Let the agent send whatsapp message.send?" });
        // The same call while the card is up raises no second card.
        expect(await gate.check(ask())).toMatchObject({ allow: false });
        expect(offered()).toHaveLength(1);
        expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
        expect(await gate.check(ask())).toEqual({ allow: true });
    });

    test("ask raises the card and waits for the answer", async () => {
        const gate = gateUnder({ useCases: { "outward.actions": "ask" } });
        const pending = gate.check(ask());
        await waitFor(() => expect(offered()).toHaveLength(1));
        const card = offered()[0];
        if (card?.kind !== "permission") {
            throw new Error("no card");
        }
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "deny" });
        expect(await pending).toMatchObject({ allow: false, reason: expect.stringContaining("The owner declined whatsapp message.send") });
    });

    test("under Comfort, a turn that took in outside content queues it", async () => {
        const taint = createTurnTaint();
        taint.mark("webchat");
        publishTurnTaint("conv-out", taint);
        const answer = await gateUnder({}).check(ask());
        expect(answer).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner: this turn took in outside content (webchat)") });
        expect(offered()).toHaveLength(1);
    });

    test("never refuses without a card, and an item for one provider beats the use case", async () => {
        const gate = gateUnder({ useCases: { "outward.actions": "never" }, items: { "outward.actions:whatsapp.*": "allow" } });
        expect(await gate.check(ask())).toEqual({ allow: true });
        expect(await gate.check(ask({ provider: "slack" }))).toMatchObject({ allow: false, reason: expect.stringContaining("slack message.send is refused by the owner's guardrails") });
        expect(offered()).toEqual([]);
    });

    test("a settings.json rule tightens Comfort but never loosens Secure", async () => {
        expect(await gateUnder({}, { "whatsapp.*": "deny" }).check(ask())).toMatchObject({ allow: false, reason: expect.stringContaining("refused") });
        expect(await gateUnder({ posture: "secure" }, { "whatsapp.message.send": "allow" }).check(ask({ call: `${SEND} again` }))).toMatchObject({
            allow: false,
            reason: expect.stringContaining("Queued for the owner"),
        });
    });

    test("with nowhere to raise a card, a queue is the approvals queue", async () => {
        const answer = await gateUnder({ posture: "secure" }).check(ask({ conversationId: undefined }));
        expect(answer).toMatchObject({ allow: false, reason: expect.stringContaining(".intentic/config/approvals/") });
        expect(offered()).toEqual([]);
    });
});
