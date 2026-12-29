import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { bookedGroups, bookingOfMessage, holdOfQueue, perMessage, queueFromMessages, unbookedOf, waitOver } from "./bookings";

// Which waiting message goes when, from both kinds of sandbox: one that books each message on its own (2026-10 on), and
// one that books the whole queue at once, whose queue-level booking is every message's.

const message = (id: string, booking: Pick<QueuedMessage, "until" | "after" | "afterTurn"> = {}): QueuedMessage => ({
    id,
    text: `say ${id}`,
    voice: `person`,
    queuedAt: 1_000,
    revision: 1,
    ...booking,
});

describe(`a queue that books each message on its own`, () => {
    const queue: ConversationQueue = {
        items: [message(`a`, { until: 5_000 }), message(`b`, { until: 5_000 }), message(`held`), message(`c`, { after: `brave-otter` })],
        revision: 4,
        paused: `stopped`,
    };

    it(`reads each message's own booking, and a Stop as the hold on the rest`, () => {
        expect(perMessage(queue)).toBe(true);
        expect(bookingOfMessage(queue, queue.items[0]!)).toEqual({ kind: `at`, at: 5_000 });
        expect(bookingOfMessage(queue, queue.items[2]!)).toBeUndefined();
        expect(bookingOfMessage(queue, queue.items[3]!)).toEqual({ kind: `after`, conversationId: `brave-otter` });
        // A review booked on that agent's work waits for its turn, and is not grouped with a wait for its land.
        expect(bookingOfMessage(queue, message(`d`, { after: `brave-otter`, afterTurn: true }))).toEqual({ kind: `after`, conversationId: `brave-otter`, turn: true });
        expect(holdOfQueue(queue)).toBe(`stopped`);
        expect(unbookedOf(queue).map((item) => item.id)).toEqual([`held`]);
    });

    it(`gathers neighbours booked alike into one group, and nothing across a message with no booking`, () => {
        expect(bookedGroups(queue).map(({ booking, ids }) => ({ booking, ids }))).toEqual([
            { booking: { kind: `at`, at: 5_000 }, ids: [`a`, `b`] },
            { booking: { kind: `after`, conversationId: `brave-otter` }, ids: [`c`] },
        ]);
        const split = { ...queue, items: [message(`a`, { until: 5_000 }), message(`held`), message(`b`, { until: 5_000 })] };
        expect(bookedGroups(split).map(({ ids }) => ids)).toEqual([[`a`], [`b`]]);
    });

    it(`lists the groups in the order they go, whatever order they were booked in, and a wait on another agent last`, () => {
        const items = [message(`land`, { after: `brave-otter` }), message(`late`, { until: 9_000 }), message(`soon`, { until: 5_000 }), message(`too`, { until: 9_000 })];
        expect(bookedGroups({ ...queue, items }).map(({ ids }) => ids)).toEqual([[`soon`], [`late`], [`too`], [`land`]]);
    });

    // A Continue booked for later carries no words: it never goes with words booked for the same moment, so it is a
    // group of its own, which its line draws without a bubble.
    it(`keeps a continuation in a group of its own, even beside words booked for the same moment`, () => {
        const continuation: QueuedMessage = { ...message(`go-on`, { until: 5_000 }), text: ``, continues: true };
        const booked = { ...queue, items: [message(`a`, { until: 5_000 }), continuation, message(`b`, { until: 5_000 })] };
        expect(bookedGroups(booked).map(({ ids, continues }) => ({ ids, continues }))).toEqual([
            { ids: [`a`], continues: false },
            { ids: [`go-on`], continues: true },
            { ids: [`b`], continues: false },
        ]);
    });

    it(`derives the queue's own fields as the sandbox does: the hold while it has a message to hold, else the soonest booking`, () => {
        const items = [message(`a`, { until: 9_000 }), message(`b`, { until: 5_000 }), message(`c`, { after: `brave-otter` })];
        expect(queueFromMessages(items, 3, undefined)).toEqual({ items, revision: 3, paused: `scheduled`, until: 5_000 });
        expect(queueFromMessages([message(`c`, { after: `brave-otter` })], 1, `stopped`)).toEqual({
            items: [message(`c`, { after: `brave-otter` })],
            revision: 1,
            paused: `scheduled`,
            after: `brave-otter`,
        });
        expect(queueFromMessages([...items, message(`held`)], 4, `stopped`)).toEqual({ items: [...items, message(`held`)], revision: 4, paused: `stopped` });
        expect(queueFromMessages([message(`now`)], 1, undefined)).toEqual({ items: [message(`now`)], revision: 1 });
    });
});

describe(`a queue booked as a whole, by a sandbox older than per-message bookings`, () => {
    const queue: ConversationQueue = { items: [message(`a`), message(`b`)], revision: 2, paused: `scheduled`, until: 5_000 };

    it(`gives every message the queue's booking, in one group, held as scheduled`, () => {
        expect(perMessage(queue)).toBe(false);
        expect(bookingOfMessage(queue, queue.items[1]!)).toEqual({ kind: `at`, at: 5_000 });
        expect(holdOfQueue(queue)).toBe(`scheduled`);
        expect(unbookedOf(queue)).toEqual([]);
        expect(bookedGroups(queue).map(({ booking, ids }) => ({ booking, ids }))).toEqual([{ booking: { kind: `at`, at: 5_000 }, ids: [`a`, `b`] }]);
    });
});

// A message booked for a spent account sat out a day after the chat had moved to one with room (2026-10-20).
it.each<[string, { provider?: string; account?: string; state: AccountState | undefined }, boolean]>([
    [`the account it waits for is still spent`, { state: { kind: `spent`, reopensAt: 9_000 } }, false],
    [`that account shows room again`, { state: { kind: `ready`, room: 40 } }, true],
    [`that account has no reading, which is no news`, { state: undefined }, false],
    [`the chat is on another account with room`, { account: `max`, state: { kind: `ready`, room: 40 } }, true],
    [`the chat is on another account that is spent too`, { account: `max`, state: { kind: `spent`, reopensAt: 9_000 } }, false],
    [`the chat is on another account that cannot run`, { account: `max`, state: { kind: `spent` } }, false],
    [`the chat is on another provider`, { provider: `codex`, state: { kind: `unknown` } }, true],
])(`says whether an allowance's wait is over: %s`, (_name, { provider = `claude`, account = `pro`, state }, over) => {
    expect(waitOver({ agent: `claude`, account: `pro` }, { provider, account, state })).toBe(over);
});
