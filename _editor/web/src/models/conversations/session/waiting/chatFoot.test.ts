import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { footWords } from "../../../../testing/footWords";
import type { OutboxEntry } from "../sendOutbox";
import { footOf } from "./chatFoot";
import type { SentWords } from "./wordsInFlight";

// Where each of a person's waiting messages stands: in the order they go, whatever keeps each of them.

const HOUR = 3_600_000;
const waiting = (text: string, over: Partial<QueuedMessage> = {}): QueuedMessage => ({ id: text, text, voice: `person`, queuedAt: 1, revision: 1, ...over });
const queue = (items: QueuedMessage[], over: Partial<ConversationQueue> = {}): ConversationQueue => ({ items, revision: 1, ...over });
const words = (text: string, over: Partial<SentWords> = {}): SentWords => ({
    key: text,
    messageId: text,
    text,
    attachments: [],
    sentAt: 1,
    standing: `leaving`,
    booking: undefined,
    stood: false,
    together: text,
    ...over,
});
const unsent = (text: string, sentAt: number, sendAt?: number): OutboxEntry => ({
    messageId: text,
    text,
    attachments: [],
    body: { prompt: text, isolated: true, ...(sendAt === undefined ? {} : { sendAt }) },
    sentAt,
});

it.each<[string, Parameters<typeof footOf>[0], ReturnType<typeof footWords>]>([
    [
        // 2026-12-29, chalk-kzgm: the going one stood below the booked one until its turn was read.
        `a message a turn has taken above one booked for later`,
        { queue: queue([waiting(`later`, { until: HOUR })], { paused: `scheduled`, until: HOUR }), sent: [words(`going`, { standing: `taken` })], outbox: [] },
        [[`going`, `sending`], [`later`, `booked`]],
    ],
    [
        `a message just sent behind the held ones it joins, and above the booked`,
        { queue: queue([waiting(`later`, { until: HOUR }), waiting(`held`)], { paused: `stopped` }), sent: [words(`new`)], outbox: [] },
        [[`held`, `held`], [`new`, `sending`], [`later`, `booked`]],
    ],
    [
        `words into a running turn above what a stop held before them`,
        { queue: queue([waiting(`held`)], { paused: `stopped` }), sent: [words(`queued since`, { standing: `queued` }), words(`going`, { standing: `taken` })], outbox: [] },
        [[`going`, `sending`], [`held`, `held`], [`queued since`, `sending`]],
    ],
    [
        `words on their way and words waiting for the sandbox in the order they were written`,
        { queue: undefined, sent: [words(`second`, { sentAt: 2 })], outbox: [unsent(`first`, 1), unsent(`third`, 3)] },
        [[`first`, `unsent`], [`second`, `sending`], [`third`, `unsent`]],
    ],
    [
        `bookings soonest first, wherever each is kept, and those waiting for another agent last`,
        {
            queue: queue([waiting(`after the fox`, { after: `fox` }), waiting(`in 3h`, { until: 3 * HOUR }), waiting(`in 1h`, { until: HOUR })], { paused: `scheduled`, until: HOUR }),
            sent: [words(`in 2h`, { booking: { sendAt: 2 * HOUR } })],
            outbox: [unsent(`in 4h`, 1, 4 * HOUR)],
        },
        [[`in 1h`, `booked`], [`in 2h`, `sending`], [`in 3h`, `booked`], [`in 4h`, `unsent`], [`after the fox`, `booked`]],
    ],
    // The composer's own line says these (ChatQueue): they go by themselves, and nothing holds them.
    [`nothing for what waits only for the running turn`, { queue: queue([waiting(`next`)]), sent: [], outbox: [] }, []],
])(`stands %s`, (_name, given, expected) => {
    expect(footWords(footOf(given))).toEqual(expected);
});

it(`orders the bookings by when they go, whatever order they were booked in`, () => {
    const parts = footOf({ queue: queue([waiting(`a`, { until: HOUR }), waiting(`b`, { until: 2 * HOUR }), waiting(`c`, { until: HOUR })], { paused: `scheduled`, until: HOUR }), sent: [], outbox: [] });
    expect(parts.map((part) => part.key)).toEqual([`a`, `c`, `b`]);
});
