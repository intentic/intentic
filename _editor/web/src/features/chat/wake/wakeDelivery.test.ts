import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { DeliveryHost, WakeConversation } from "./wakeDelivery";

jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
const { GLANCE_MS, WakeDelivery } = await import(`./wakeDelivery`);

// The moment between words said to the agent and their going: they wait on a card bound where the rule says, and then go,
// go elsewhere, or go nowhere; what they went to is where the next words go on.
const NOW = 1_800_000_000_000;
const RECENT: WakeConversation = { id: `a`, title: `Chat a`, asking: false, running: false, lastSaidAt: NOW - 60_000 };

const listening = ({ focused, assistant, waits = false }: { focused?: WakeConversation; assistant?: WakeConversation; waits?: boolean } = {}) => {
    const open = [focused, assistant].filter((conversation) => conversation !== undefined);
    // What was done with the words, in order.
    const done: string[] = [];
    const answer = jest.fn<DeliveryHost[`answer`]>(() => true);
    const host: DeliveryHost = {
        now: () => NOW,
        waitsForSend: () => waits,
        lookup: (id) => open.find((conversation) => conversation.id === id),
        focused: () => focused,
        assistant: () => assistant,
        startNew: (text) => {
            const id = `new-${done.length}`;
            done.push(`new: ${text}`);
            open.push({
                id,
                title: undefined,
                asking: false,
                running: text !== ``,
                lastSaidAt: undefined,
            });
            return id;
        },
        continueIn: (id, text) => done.push(`${id}: ${text}`),
        answer,
        unclear: () => done.push(`unclear`),
        expectRequest: () => done.push(`expects a request`),
        hold: () => undefined,
        sent: () => undefined,
        notify: () => undefined,
        dropped: () => done.push(`dropped`),
    };
    return { delivery: new WakeDelivery(host), done, answer };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test(`words wait on the card for a moment, then go by themselves, and the next ones go on in the same session`, async () => {
    const { delivery, done } = listening();
    delivery.heard({ text: `fix the build`, via: `wake` });
    await advanceTimersByTimeAsync(GLANCE_MS - 1);
    expect([done, delivery.pending.value?.to.route.kind]).toEqual([[], `new`]);
    await advanceTimersByTimeAsync(1);
    expect([done, delivery.pending.value, delivery.sent.value?.id]).toEqual([[`new: fix the build`], undefined, `new-0`]);
    delivery.heard({ text: `and the lint too`, via: `wake` });
    delivery.sendNow();
    expect(done.at(-1)).toBe(`new-0: and the lint too`);
    // Sent on the press, never a second time by the clock.
    await advanceTimersByTimeAsync(GLANCE_MS * 2);
    expect(done).toHaveLength(2);
});

test(`switched they go to the other place, and dropped nowhere`, async () => {
    const { delivery, done } = listening({ focused: RECENT });
    delivery.heard({ text: `look at the logs`, via: `wake` });
    expect(delivery.pending.value?.to).toEqual({ route: { kind: `continue`, id: `a`, why: `screen` }, title: `Chat a` });
    delivery.switchRoute();
    delivery.sendNow();
    delivery.heard({ text: `never mind`, via: `wake` });
    delivery.cancel();
    await advanceTimersByTimeAsync(GLANCE_MS * 2);
    expect(done).toEqual([`new: look at the logs`, `dropped`]);
});

test.each([
    [`goes there at once`, false, [`new: `, `expects a request`, `new-0: write the release notes`]],
    [`waits on the card for a reader who sends spoken words themselves`, true, [`new: `, `expects a request`]],
])(`"new session" alone opens one, and the phrase after it %s`, async (_name, waits, went) => {
    const { delivery, done } = listening({ focused: { ...RECENT, running: true }, waits });
    delivery.heard({ text: `new session`, via: `wake` });
    delivery.heard({ text: `write the release notes`, via: `called` });
    await advanceTimersByTimeAsync(GLANCE_MS * 10);
    expect(done).toEqual(went);
    delivery.sendNow();
    expect(done.at(-1)).toBe(`new-0: write the release notes`);
});

test(`words said over a waiting card answer it, or are said back as unclear`, () => {
    const { delivery, done, answer } = listening({ focused: { ...RECENT, asking: true } });
    for (const text of [`yes`, `banana`]) {
        delivery.heard({ text, via: `following` });
        delivery.sendNow();
        answer.mockReturnValue(false);
    }
    expect([answer.mock.calls, done]).toEqual([
        [
            [`a`, `yes`],
            [`a`, `banana`],
        ],
        [`unclear`],
    ]);
});

test(`for a reader who sends spoken words themselves, they never go by the clock, switched or not`, async () => {
    const { delivery, done } = listening({ focused: RECENT, waits: true });
    delivery.heard({ text: `and add tests`, via: `wake` });
    await advanceTimersByTimeAsync(GLANCE_MS * 10);
    delivery.switchRoute();
    await advanceTimersByTimeAsync(GLANCE_MS * 10);
    expect(done).toEqual([]);
    delivery.sendNow();
    expect(done).toEqual([`new: and add tests`]);
});

test(`on Home everything goes to the assistant, a new session asked for by name included, with nowhere else offered`, async () => {
    const { delivery, done } = listening({ focused: RECENT, assistant: { ...RECENT, id: `home`, lastSaidAt: undefined } });
    delivery.heard({ text: `new session, add French`, via: `wake` });
    expect([delivery.pending.value?.to.route, delivery.pending.value?.instead]).toEqual([{ kind: `continue`, id: `home`, why: `home` }, undefined]);
    await advanceTimersByTimeAsync(GLANCE_MS);
    expect(done).toEqual([`home: new session, add French`]);
});
