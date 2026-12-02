import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createHeldCards } from "../../guard/held-cards.js";
import { createOutwardGate } from "../../guard/outbound-guard.js";
import { queuedNeedsHarness } from "../../guard/queue/queued-needs.testing.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { type GuardedSend, sendAsk } from "./send-guard.js";

// An agent's message to a contact, as the outward gate holds it under Secure, where every outward action is queued for the
// owner: the need asks about the contact, shows the whole send, and the owner's yes is kept for exactly that send.

const queued = queuedNeedsHarness();
beforeEach(() => queued.reset());

const gate = createOutwardGate({
    guardrails: guardrailsAt({ posture: "secure" }),
    actionRules: async () => ({}),
    cards: {
        cards: parkedCards(memoryFleet().conversations),
        liveRun: (conversationId) => (conversationId === undefined ? undefined : { conversationId, push: () => undefined }),
        observe: () => {},
        awaiting: () => {},
    },
    hold: { held: createHeldCards(async () => undefined), finished: () => undefined, queue: queued.queue },
});

const CONTACT = "acme.example/ops";
const NOTE: GuardedSend = { text: "the logs you asked for", subject: "logs", files: [] };
const send = (message: GuardedSend) => gate.check(sendAsk("conv-send", CONTACT, message));

test("the need names the contact and shows the whole send; the owner's yes is never spent on the same words with a file added", async () => {
    expect(await send(NOTE)).toMatchObject({ allow: false, reason: expect.stringContaining("Queued for the owner") });
    const [need] = await queued.all();
    expect(need).toMatchObject({
        title: `Let the agent send a message to ${CONTACT}?`,
        subject: { call: { gate: "outward", provider: "messages", type: "message.send", text: `To ${CONTACT}\nSubject: logs\n\nthe logs you asked for` } },
    });
    await queued.approve(need?.id ?? "");
    const withFile: GuardedSend = { ...NOTE, files: [{ name: "id_rsa", data: Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----").toString("base64") }] };
    expect(await send(withFile)).toMatchObject({ allow: false });
    const [fileNeed] = await queued.all();
    expect(fileNeed?.subject).toMatchObject({ call: { text: expect.stringContaining("Files: id_rsa (35 bytes)") } });
    expect(await send({ ...NOTE, subject: "something else" })).toMatchObject({ allow: false });
    expect(await send(NOTE)).toEqual({ allow: true, approvedBy: "owner@corp.com" });
    expect(await send(NOTE)).toMatchObject({ allow: false });
});
