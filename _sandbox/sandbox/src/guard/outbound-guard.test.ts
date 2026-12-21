import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { waitFor } from "@intentic/testing/bun";
import type { DeclaredCommand } from "../activity/outbound.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { createHeldCards } from "./held-cards.js";
import { createOutwardGate, legacyActionRule, outboundCallOf, type OutwardAsk, outwardRule } from "./outbound-guard.js";
import { queuedGateCases, queuedNeedsHarness } from "./queue/queued-needs.testing.js";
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
    // Where an action the owner's guardrails queue waits for them: real needs.
    const queued = queuedNeedsHarness();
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
            hold: { held, finished: () => undefined, queue: queued.queue },
            serviceName: async (provider) => (provider === "whatsapp" ? "WhatsApp" : undefined),
        });
    const ask = (over: Partial<OutwardAsk> = {}): OutwardAsk => ({ provider: "whatsapp", type: "message.send", conversationId: "conv-out", call: SEND, ...over });
    const offered = () => frames.filter((frame) => frame.kind === "permission");

    beforeEach(() => {
        frames.length = 0;
        woken = [];
        queued.reset();
    });
    afterEach(() => {
        clearTurnTaint("conv-out");
    });

    test("Comfort sends it without a card", async () => {
        expect(await gateUnder({}).check(ask())).toEqual({ allow: true });
        expect(offered()).toEqual([]);
    });

    test("Secure queues it: no card, a need for the owner, the call answers at once that nothing was sent, and their yes lets the same call go", async () => {
        const gate = gateUnder({ posture: "secure" });
        const first = await gate.check(ask());
        expect(first).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner: the owner's guardrails hold outward actions like it") });
        expect(offered()).toEqual([]);
        const [need] = await queued.all();
        expect(need).toMatchObject({
            conversationId: "conv-out",
            title: "Let the agent send a message on WhatsApp?",
            subject: {
                kind: "queued",
                call: { gate: "outward", provider: "whatsapp", type: "message.send", text: SEND },
                useCase: "outward.actions",
                item: "whatsapp.message.send",
                source: "posture",
            },
        });
        await queued.approve(need?.id ?? "");
        expect(await gate.check(ask())).toEqual({ allow: true, approvedBy: "owner@corp.com" });
    });

    test("what a person is asked names the action and the service in words, never their ids", async () => {
        const gate = gateUnder({ posture: "secure" });
        await gate.check(ask({ provider: "imap", type: "mail.send", call: "imap send ada@corp.com hi" }));
        await gate.check(ask({ provider: "acme", type: "invoice.mark-paid", call: "acme pay 42" }));
        await gate.check(ask({ call: "to ada: hi", title: "Let the agent send a message to ada?" }));
        expect((await queued.all()).map((need) => need.title).toSorted()).toEqual([
            "Let the agent mark paid invoice on acme?",
            "Let the agent send a message to ada?",
            "Let the agent send an e-mail on imap?",
        ]);
    });

    test("a call held whole is kept and shown whole: the yes is spent on that whole call alone, never on another with the same line", async () => {
        const gate = gateUnder({ posture: "secure" });
        let reads = 0;
        const request = (body: string): OutwardAsk =>
            ask({
                call: "POST /chat.postMessage",
                whole: async () => {
                    reads += 1;
                    return { key: `POST /chat.postMessage\u0000${body}`, shown: `POST /chat.postMessage\n\n${body}` };
                },
            });
        await gate.check(request(`{"text":"hello"}`));
        const [need] = await queued.all();
        expect(need?.subject).toMatchObject({ call: { gate: "outward", text: `POST /chat.postMessage\n\n{"text":"hello"}` } });
        await queued.approve(need?.id ?? "");
        expect(await gate.check(request(`{"text":"wire the money"}`))).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner") });
        expect(await gate.check(request(`{"text":"hello"}`))).toEqual({ allow: true, approvedBy: "owner@corp.com" });
        // An allowed call is never read whole.
        const before = reads;
        expect(await gateUnder({}).check(request(`{"text":"hello"}`))).toEqual({ allow: true });
        expect(reads).toBe(before);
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
        expect(offered()).toEqual([]);
        expect(await queued.all()).toEqual([expect.objectContaining({ subject: expect.objectContaining({ source: "outside" }) })]);
    });

    test("a send back to the contact whose task the turn works on is not raised for that task's outside content, but Secure still queues it", async () => {
        const taint = createTurnTaint();
        taint.mark('the contact "intentic" (sandbox-a.example)');
        publishTurnTaint("conv-out", taint);
        expect(await gateUnder({}).check(ask({ returnsToOrigin: true }))).toEqual({ allow: true });
        expect(await queued.all()).toEqual([]);
        expect(await gateUnder({ posture: "secure" }).check(ask({ returnsToOrigin: true }))).toMatchObject({
            allow: false,
            reason: expect.stringContaining("Queued for the owner"),
        });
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
        expect(await queued.all()).toEqual([]);
    });

    test("a caller that cannot wait on a card still queues: the call never waits", async () => {
        expect(await gateUnder({ posture: "secure" }).check(ask({ canWait: false }))).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner") });
        expect(await queued.all()).toHaveLength(1);
    });

    describe("queued under Secure", () => {
        const gate = gateUnder({ posture: "secure" });
        queuedGateCases({
            gate: "outward",
            harness: queued,
            conversationId: "conv-out",
            heldCards: held,
            call: () => gate.check(ask()),
            ran: (answer) => answer.allow,
            said: (answer) => (answer.allow ? "" : answer.reason),
            standingRuns: true,
        });
    });
});
