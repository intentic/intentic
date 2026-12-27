import "@intentic/testing/dom";
import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { fleetAgent } from "../../../testing/fleetAgent";

const queueResume = jest.fn<SandboxRpc["agent"]["queueResume"]>();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agent: { queueResume } }) }));

const { bookedNext, pressSendBooked, sendBookedWork } = await import("./sendBooked");
const { forgetOperations, operationAt } = await import("../../../workbench/operations/operations");

const NOON = 1_800_000_000_000;
const waiting = (id: string, over: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, text: id, voice: `person`, revision: 1, ...over }) as QueuedMessage;
const queued = (...items: QueuedMessage[]): ConversationQueue => ({ items, revision: 1, paused: `scheduled` });

afterEach(() => {
    queueResume.mockReset();
    forgetOperations();
});

// The corner names one booking; every other keeps its own time, as from the chat.
test.each<[string, Parameters<typeof bookedNext>[0], readonly string[] | undefined]>([
    [
        `the messages booked for that instant`,
        { next: { kind: `send`, at: NOON, count: 3 }, queue: queued(waiting(`late`, { until: NOON + 1 }), waiting(`a`, { until: NOON }), waiting(`b`, { until: NOON })) },
        [`a`, `b`],
    ],
    [
        `a booked Continue alone, never the words beside it`,
        { next: { kind: `send`, at: NOON, count: 2 }, queue: queued(waiting(`go`, { until: NOON, continues: true }), waiting(`words`, { until: NOON })) },
        [`go`],
    ],
    [
        `what waits for another agent's land`,
        { next: { kind: `land`, after: `b1`, count: 1 }, queue: queued(waiting(`now`), waiting(`behind`, { after: `b1` })) },
        [`behind`],
    ],
    [`the whole queue of a sandbox that books it whole`, { next: { kind: `send`, at: NOON, count: 1 }, queue: { ...queued(waiting(`a`)), until: NOON } }, undefined],
])(`sends %s`, (_case, card, ids) => {
    expect(bookedNext(card)).toEqual(ids);
});

it(`names those messages to the sandbox, and says why where it holds them all the same`, async () => {
    const card = fleetAgent(`a1`, { next: { kind: `send`, at: NOON, count: 1 }, queue: queued(waiting(`m1`, { until: NOON, continues: true })) });
    queueResume.mockResolvedValueOnce({ run: `r1`, queue: { items: [], revision: 2 } } as never);
    pressSendBooked(card);
    await Bun.sleep(0);
    expect(queueResume.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `a1`, ids: [`m1`] }]);
    expect(operationAt(sendBookedWork(`a1`))?.state).not.toBe(`failed`);

    queueResume.mockResolvedValueOnce({ reason: `The allowance is spent.`, queue: card.queue } as never);
    pressSendBooked(card);
    await Bun.sleep(0);
    const refused = operationAt(sendBookedWork(`a1`));
    expect([refused?.state, JSON.stringify(refused?.failure)]).toEqual([`failed`, expect.stringContaining(`The allowance is spent.`)]);
});
