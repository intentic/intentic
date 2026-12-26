import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { DeliveryHost, WakeConversation } from "./wakeDelivery";

jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
const { GLANCE_MS, MORE_MS, WakeDelivery } = await import(`./wakeDelivery`);

// The moment between words said to the agent and their going: they wait on a card bound where the rule says, and then go,
// go elsewhere, or go nowhere; what they went to is where the next words go on.
const NOW = 1_800_000_000_000;
const RECENT: WakeConversation = { id: `a`, title: `Chat a`, asking: false, running: false, lastSaidAt: NOW - 60_000 };

const listening = ({
    focused,
    assistant,
    waits = false,
    reads = () => `choice`,
}: { focused?: WakeConversation; assistant?: WakeConversation; waits?: boolean; reads?: DeliveryHost[`reads`] } = {}) => {
    const open = [focused, assistant].filter((conversation) => conversation !== undefined);
    // What was done with the words, in order.
    const done: string[] = [];
    // How long more words were expected on the card, each time that changed.
    const more: (number | boolean)[] = [];
    // What a reader looking elsewhere was told.
    const told: string[] = [];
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
        reads,
        unclear: () => done.push(`unclear`),
        expectRequest: () => done.push(`expects a request`),
        expectMore: (ms) => more.push(ms),
        after: (ms, run) => {
            const timer = setTimeout(run, ms);
            return () => clearTimeout(timer);
        },
        hold: () => undefined,
        sent: () => undefined,
        notify: (what, _to, text) => told.push(`${what}: ${text}`),
        dropped: () => done.push(`dropped`),
    };
    return { delivery: new WakeDelivery(host), done, answer, more, told };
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

// 2026-12-26: "Leon, fix the build", said with a question open, was two seconds from being sent as its answer.
test.each<[string, ReturnType<DeliveryHost[`reads`]>, `wake` | `following`, string, boolean]>([
    [`a choice of the question's own answers it by itself`, `choice`, `wake`, `answer`, false],
    [`a call that may be about something else waits for the reader`, `own`, `wake`, `answer`, true],
    [`words said back to the agent without its name are the answer`, `own`, `following`, `answer`, false],
    [`words the card cannot read go on in the conversation`, undefined, `wake`, `continue`, false],
])(`with a question open, %s`, async (_name, read, via, kind, unsure) => {
    const { delivery } = listening({ focused: { ...RECENT, asking: true }, reads: () => read });
    delivery.heard({ text: `fix the build`, via });
    expect(delivery.pending.value).toMatchObject({ to: { route: { kind } }, unsure });
    await advanceTimersByTimeAsync(GLANCE_MS * 5);
    expect(delivery.pending.value === undefined).toBe(!unsure);
});

test(`words waiting to be told whether they are an answer go by themselves once the reader sends them elsewhere`, async () => {
    const { delivery, done, told } = listening({ focused: { ...RECENT, asking: true }, reads: () => `own` });
    delivery.heard({ text: `fix the build`, via: `wake` });
    expect(told).toEqual([`waiting: fix the build`]);
    delivery.switchRoute();
    await advanceTimersByTimeAsync(GLANCE_MS);
    expect(done).toEqual([`new: fix the build`]);
});

test(`words a spoken "cancel" dropped can be put back for a moment, and ones dropped by hand are gone`, async () => {
    const { delivery, done } = listening({ focused: RECENT, waits: true });
    delivery.heard({ text: `look at the logs`, via: `wake` });
    delivery.heard({ text: `no`, via: `adding` });
    expect([delivery.pending.value, delivery.cancelled.value?.text]).toEqual([undefined, `look at the logs`]);
    delivery.putBack();
    expect([delivery.pending.value?.text, delivery.cancelled.value]).toEqual([`look at the logs`, undefined]);
    delivery.cancel();
    expect(delivery.cancelled.value).toBeUndefined();
    delivery.heard({ text: `look again`, via: `wake` });
    delivery.heard({ text: `cancel`, via: `adding` });
    await advanceTimersByTimeAsync(10_000);
    delivery.putBack();
    expect([delivery.pending.value, delivery.cancelled.value]).toEqual([undefined, undefined]);
    expect(done).toEqual([`dropped`, `dropped`, `dropped`]);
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

test(`words said while others wait on the card are added to them, and wait a fresh moment with them`, async () => {
    const { delivery, done } = listening();
    delivery.heard({ text: `Fix the build.`, via: `wake` });
    await advanceTimersByTimeAsync(GLANCE_MS - 1);
    delivery.keep(`speaking`, true);
    expect(delivery.pending.value?.until).toBeUndefined();
    await advanceTimersByTimeAsync(GLANCE_MS * 3);
    delivery.heard({ text: `And run the tests.`, via: `adding` });
    delivery.keep(`speaking`, false);
    expect([done, delivery.pending.value?.text]).toEqual([[], `Fix the build. And run the tests.`]);
    await advanceTimersByTimeAsync(GLANCE_MS);
    expect(done).toEqual([`new: Fix the build. And run the tests.`]);
});

test.each([
    [`Send it.`, [`a: look at the logs`]],
    [`Wyślij!`, [`a: look at the logs`]],
    [`Never mind.`, [`dropped`]],
    [`Anuluj`, [`dropped`]],
])(`"%s" said over the card is a word to the card`, (word, went) => {
    const { delivery, done } = listening({ focused: RECENT, waits: true });
    delivery.heard({ text: `look at the logs`, via: `wake` });
    delivery.heard({ text: word, via: `adding` });
    expect([done, delivery.pending.value]).toEqual([went, undefined]);
});

test(`"new session" over the card sends it to one, and "send it to Ada" is more of the request`, () => {
    const { delivery, done } = listening({ focused: RECENT, waits: true });
    delivery.heard({ text: `write it up`, via: `wake` });
    delivery.heard({ text: `New session.`, via: `adding` });
    delivery.heard({ text: `Send it to Ada`, via: `adding` });
    expect(delivery.pending.value).toMatchObject({ text: `write it up Send it to Ada`, to: { route: { kind: `new` } } });
    delivery.sendNow();
    expect(done).toEqual([`new: write it up Send it to Ada`]);
});

test(`a word the reader corrects is what goes, and the clock stands while they have the card in hand`, async () => {
    const { delivery, done } = listening();
    delivery.heard({ text: `fix the bill`, via: `wake` });
    delivery.keep(`reader`, true);
    await advanceTimersByTimeAsync(GLANCE_MS * 5);
    delivery.edit(`fix the build`);
    delivery.keep(`reader`, false);
    await advanceTimersByTimeAsync(GLANCE_MS);
    expect(done).toEqual([`new: fix the build`]);
});

test(`a card with no clock takes more for a while, not for as long as it waits, and tells a reader who is not looking`, () => {
    const { delivery, more, told } = listening({ waits: true });
    delivery.heard({ text: `fix the build`, via: `wake` });
    // The room talking on does not hold it open.
    delivery.keep(`speaking`, true);
    delivery.keep(`speaking`, false);
    expect([more, told]).toEqual([[MORE_MS], [`waiting: fix the build`]]);
    delivery.sendNow();
    expect([more, told]).toEqual([
        [MORE_MS, false],
        [`waiting: fix the build`, `sent: fix the build`],
    ]);
});

const HOME: WakeConversation = { ...RECENT, id: `home`, lastSaidAt: undefined };

test(`on Home everything goes to the assistant, a new session asked for by name included, with nowhere else offered`, async () => {
    const { delivery, done } = listening({ focused: RECENT, assistant: HOME });
    delivery.heard({ text: `new session, add French`, via: `wake` });
    expect([delivery.pending.value?.to.route, delivery.pending.value?.instead]).toEqual([{ kind: `continue`, id: `home`, why: `home` }, undefined]);
    // Nor is there one to send them to instead, so the words asking for it are more of what is said.
    delivery.heard({ text: `New session.`, via: `adding` });
    await advanceTimersByTimeAsync(GLANCE_MS);
    expect(done).toEqual([`home: new session, add French New session.`]);
});

test(`words called out over the assistant's question that are no answer to it are said to it instead`, () => {
    const asks = { ...HOME, asking: true };
    const answered = listening({ assistant: asks });
    answered.delivery.heard({ text: `the second one`, via: `wake` });
    expect(answered.delivery.pending.value?.to.route).toEqual({ kind: `answer`, id: `home`, why: `home` });
    const { delivery } = listening({ assistant: asks, reads: () => undefined });
    delivery.heard({ text: `what is the weather`, via: `wake` });
    expect(delivery.pending.value?.to.route).toEqual({ kind: `continue`, id: `home`, why: `home` });
});
