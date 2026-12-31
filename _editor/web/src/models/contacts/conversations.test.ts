import type { S2sContact, S2sContactTask, S2sThread, S2sThreadMessage, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { effectScope, nextTick, ref } from "vue";
import { inSetup, provided } from "../../testing/inSetup";
import { receiveDesktopShown } from "../../workbench/window/onScreen";
import { MESSAGES_API, type MessagesApi } from "./messagesApi";
import { showTimeline, startMessageReads } from "./messageReads";
import { chatList, firstUnreadOf, replyThread, takesMessages, timelineOf, unreadThreadsOf } from "./conversations";

// The Contacts page as a messenger: one row per contact, the most recent first, and one timeline per contact merging its
// threads and the tasks it handed this sandbox.

const FP = `isk1:${`abcd`.repeat(13)}`;
const MIN = 60_000;
// Noon on a fixed day, local time, so a run of messages never straddles a midnight by accident.
const NOON = new Date(2026, 10, 20, 12, 0, 0).getTime();

const contact = (id: string, extra: Partial<S2sContact> = {}): S2sContact => ({
    id,
    address: `${id}.example.com`,
    name: id,
    host: `${id}.example.com`,
    domains: [],
    fingerprint: FP,
    scope: { kind: `sandbox` },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
});

const summary = (id: string, partner: string, at: number, extra: Partial<S2sThreadSummary> = {}): S2sThreadSummary => ({
    id,
    contact: partner,
    contactName: partner,
    scope: { kind: `sandbox` },
    last: { at, direction: `in`, preview: `said at ${at}` },
    unread: 0,
    messages: 1,
    undelivered: 0,
    ...extra,
});

const task = (partner: string, requestId: string, askedAt: number, state: S2sContactTask[`state`] = `held`): S2sContactTask => ({
    contact: partner,
    contactName: partner,
    requestId,
    conversationId: `link-${requestId}`,
    state,
    askedAt,
    updatedAt: askedAt,
});

let ids = 0;
const message = (thread: string, direction: `in` | `out`, at: number, extra: Partial<S2sThreadMessage> = {}): S2sThreadMessage => ({
    id: `0190a5b2-0000-7000-8000-${String((ids += 1)).padStart(12, `0`)}`,
    thread,
    contact: `c1`,
    direction,
    kind: `message`,
    text: `at ${at}`,
    attachments: [],
    sentAt: at,
    read: true,
    ...extra,
});

const thread = (id: string, messages: readonly S2sThreadMessage[], subject?: string): S2sThread => {
    const head = summary(id, `c1`, messages.at(-1)?.sentAt ?? 0);
    if (subject !== undefined) {
        head.subject = subject;
    }
    return { thread: head, messages: [...messages] };
};

describe(`chatList`, () => {
    it(`puts requests first, oldest first, and leaves blocked contacts to Settings`, () => {
        const list = chatList([contact(`late`, { state: `pending-in`, createdAt: 9 }), contact(`early`, { state: `pending-in`, createdAt: 1 }), contact(`gone`, { state: `blocked` })], [], []);
        expect(list.requests.map((each) => each.id)).toEqual([`early`, `late`]);
        expect(list.partners).toEqual([]);
    });

    it(`orders partners by their latest activity, a message or a task, and counts what waits in each`, () => {
        const list = chatList(
            [contact(`quiet`, { createdAt: 5 }), contact(`chatty`), contact(`asking`)],
            [summary(`t1`, `chatty`, 100, { unread: 2 }), summary(`t2`, `chatty`, 300, { unread: 1, undelivered: 1 })],
            [task(`asking`, `r1`, 200)],
        );
        expect(list.partners.map((partner) => [partner.id, partner.lastAt, partner.unread, partner.undelivered, partner.waiting])).toEqual([
            [`chatty`, 300, 3, 1, 0],
            [`asking`, 200, 0, 0, 1],
            [`quiet`, 5, 0, 0, 0],
        ]);
        expect(list.partners[0]?.last?.preview).toBe(`said at 300`);
    });

    it(`calls nobody gone until the contacts are read, and leaves each one open to write to`, () => {
        const threads = [summary(`t1`, `alpha`, 50), summary(`t2`, `removed`, 40)];
        const standing = (contacts: readonly S2sContact[] | undefined) =>
            chatList(contacts, threads, []).partners.map((partner) => [partner.id, partner.gone, takesMessages(partner)]);
        expect(standing(undefined)).toEqual([
            [`alpha`, false, true],
            [`removed`, false, true],
        ]);
        expect(standing([contact(`alpha`)])).toEqual([
            [`alpha`, false, true],
            [`removed`, true, false],
        ]);
        expect(standing([contact(`alpha`, { state: `key-changed` }), contact(`removed`, { state: `pending-out` })])).toEqual([
            [`alpha`, false, false],
            [`removed`, false, false],
        ]);
    });

    it(`marks a changed key, or a notice that asks for a look, and not a rotation its old key vouched for`, () => {
        const list = chatList(
            [contact(`a`, { state: `key-changed` }), contact(`b`, { notices: [{ kind: `rekeyed-by-domain`, at: 1, seen: false }] }), contact(`c`, { notices: [{ kind: `rotated`, at: 1, seen: false }] })],
            [],
            [],
        );
        expect(list.partners.map((partner) => [partner.id, partner.attention])).toEqual([
            [`a`, true],
            [`b`, true],
            [`c`, false],
        ]);
    });
});

describe(`timelineOf`, () => {
    it(`merges threads by time, with a topic line where a thread with a subject takes over`, () => {
        const plain = thread(`t1`, [message(`t1`, `in`, NOON), message(`t1`, `out`, NOON + 30 * MIN)]);
        const topical = thread(`t2`, [message(`t2`, `in`, NOON + 10 * MIN)], `Invoices`);
        const entries = timelineOf([plain, topical], []);
        expect(entries.map((entry) => (entry.kind === `message` ? `${entry.kind}:${entry.message.thread}` : entry.kind === `topic` ? `topic:${entry.subject ?? `none`}` : entry.kind))).toEqual([
            `day`,
            `message:t1`,
            `topic:Invoices`,
            `message:t2`,
            `topic:none`,
            `message:t1`,
        ]);
    });

    it(`places a task at the moment it was asked, breaking the run around it`, () => {
        const entries = timelineOf([thread(`t1`, [message(`t1`, `in`, NOON), message(`t1`, `in`, NOON + 2 * MIN)])], [task(`c1`, `r1`, NOON + MIN)]);
        expect(entries.map((entry) => (entry.kind === `message` ? [entry.kind, entry.opens] : [entry.kind]))).toEqual([[`day`], [`message`, true], [`task`], [`message`, true]]);
    });

    it(`draws a call as a line of its own, breaking the run around it`, () => {
        const missed = { outcome: `missed`, video: true, by: `Ada` } as const;
        const entries = timelineOf([thread(`a`, [message(`a`, `in`, 1_000), message(`a`, `in`, 2_000, { kind: `call`, call: missed, read: false }), message(`a`, `in`, 3_000)])], []);
        expect(entries.map((entry) => entry.kind)).toEqual([`day`, `message`, `call`, `message`]);
        expect(entries[2]).toMatchObject({ at: 2_000, direction: `in`, log: missed });
        expect(entries[1]).toMatchObject({ closes: true });
        expect(entries[3]).toMatchObject({ opens: true });
    });

    it(`opens a new run where another chat of the contact's speaks`, () => {
        const entries = timelineOf(
            [thread(`t1`, [message(`t1`, `in`, NOON, { fromChat: `finch` }), message(`t1`, `in`, NOON + MIN, { fromChat: `finch` }), message(`t1`, `in`, NOON + 2 * MIN, { fromChat: `wren` })])],
            [],
        );
        expect(entries.flatMap((entry) => (entry.kind === `message` ? [entry.opens] : []))).toEqual([true, false, true]);
    });

    it(`says which chats heard a message once for those in a row that the same ones heard`, () => {
        const by = (...chats: string[]) => ({ heardBy: chats.map((chat) => ({ chat, why: `follows` as const, how: `started` as const })) });
        const held = { heardBy: [{ chat: `a1`, why: `follows` as const, how: `held` as const, reason: `20 turns this hour` }] };
        const said = (...extras: Partial<S2sThreadMessage>[]) =>
            timelineOf([thread(`t1`, extras.map((extra, at) => message(`t1`, `in`, NOON + at * MIN, extra)))], []).flatMap((entry) => (entry.kind === `message` ? [entry.heard] : []));
        expect(said(by(`a1`), by(`a1`), by(`a1`, `a2`), {})).toEqual([false, true, true, false]);
        // One it did not get into is said wherever that happened.
        expect(said(by(`a1`), held)).toEqual([true, true]);
    });

    it(`opens a new run on another side, another sender, or ten minutes later, and closes the one before`, () => {
        const agent = { kind: `conversation`, id: `brave-otter` } as const;
        const entries = timelineOf(
            [
                thread(`t1`, [
                    message(`t1`, `out`, NOON),
                    message(`t1`, `out`, NOON + MIN),
                    message(`t1`, `out`, NOON + 2 * MIN, { by: agent }),
                    message(`t1`, `out`, NOON + 15 * MIN, { by: agent }),
                    message(`t1`, `in`, NOON + 16 * MIN),
                ]),
            ],
            [],
        );
        expect(entries.flatMap((entry) => (entry.kind === `message` ? [[entry.opens, entry.closes]] : []))).toEqual([
            [true, false],
            [false, true],
            [true, true],
            [true, true],
            [true, true],
        ]);
    });

    it(`names what a message answers, unless that is the one right above it`, () => {
        const asked = message(`t1`, `out`, NOON);
        const straight = message(`t1`, `in`, NOON + MIN, { replyTo: asked.id });
        const later = message(`t1`, `in`, NOON + 2 * MIN, { replyTo: asked.id });
        const gone = message(`t1`, `in`, NOON + 3 * MIN, { replyTo: `0190a5b2-0000-7000-8000-0000deadbeef` });
        const entries = timelineOf([thread(`t1`, [asked, straight, later, gone])], []);
        expect(entries.flatMap((entry) => (entry.kind === `message` ? [entry.answers?.id] : []))).toEqual([undefined, undefined, asked.id, undefined]);
    });

    it(`draws one line where the unread part begins, breaking the run, and none over the very first message`, () => {
        const first = message(`t1`, `in`, NOON);
        const second = message(`t1`, `in`, NOON + MIN, { read: false });
        const threads = [thread(`t1`, [first, second])];
        const kinds = (from: string | undefined) => timelineOf(threads, [], from).map((entry) => (entry.kind === `message` ? [entry.kind, entry.opens] : [entry.kind]));
        expect(kinds(second.id)).toEqual([[`day`], [`message`, true], [`unread`], [`message`, true]]);
        expect(kinds(first.id)).toEqual([[`day`], [`message`, true], [`message`, false]]);
        expect(kinds(undefined)).toEqual([[`day`], [`message`, true], [`message`, false]]);
    });

    it(`heads each day, and says which sent messages were read`, () => {
        const entries = timelineOf([thread(`t1`, [message(`t1`, `out`, NOON, { readAt: NOON + MIN }), message(`t1`, `out`, NOON + 24 * 60 * MIN)])], []);
        expect(entries.map((entry) => (entry.kind === `message` ? entry.read : entry.kind))).toEqual([`day`, true, `day`, false]);
    });
});

describe(`replyThread and unreadThreadsOf`, () => {
    it(`replies into the most recently active thread`, () => {
        expect(replyThread([summary(`old`, `c1`, 1), summary(`new`, `c1`, 9)])).toBe(`new`);
        expect(replyThread([])).toBeUndefined();
    });

    it(`finds where the reader left off: the oldest received and unread, in whichever thread it came`, () => {
        const older = message(`b`, `in`, 5, { read: false });
        const threads = [thread(`a`, [message(`a`, `in`, 1), message(`a`, `in`, 9, { read: false })]), thread(`b`, [message(`b`, `out`, 2, { read: false }), older])];
        expect(firstUnreadOf(threads)?.id).toBe(older.id);
        expect(firstUnreadOf([thread(`a`, [message(`a`, `in`, 1)])])).toBeUndefined();
    });

    it(`names the threads with something received and unread`, () => {
        const unread = message(`a`, `in`, 1, { read: false });
        const threads = [thread(`a`, [unread]), thread(`b`, [message(`b`, `out`, 1, { read: false })]), thread(`c`, [message(`c`, `in`, 1)])];
        expect(unreadThreadsOf(threads)).toEqual([{ id: `a`, last: unread.id }]);
    });
});

it(`acknowledges arrivals once when both the timeline and its window are visible`, async () => {
    const markRead = jest.fn(async (_id: string) => {});
    const api = unstubbed<MessagesApi>(`messages`, { markRead });
    const incoming = () => thread(`a`, [message(`a`, `in`, 1, { read: false })]);
    const threads = ref([incoming()]);
    const visible = ref(true);
    receiveDesktopShown(false);
    const runner = effectScope();
    runner.run(startMessageReads);
    const pane = inSetup(() => showTimeline(threads, visible), { provides: [provided(MESSAGES_API, api)] });
    try {
        threads.value = [incoming()];
        await nextTick();
        expect(markRead).not.toHaveBeenCalled();
        visible.value = false;
        receiveDesktopShown(true);
        await nextTick();
        expect(markRead).not.toHaveBeenCalled();
        visible.value = true;
        await nextTick();
        expect(markRead.mock.calls).toEqual([[`a`]]);
        threads.value = [...threads.value];
        await nextTick();
        expect(markRead).toHaveBeenCalledTimes(1);
        threads.value = [incoming()];
        await nextTick();
        expect(markRead).toHaveBeenCalledTimes(2);
        pane.stop();
        threads.value = [incoming()];
        await nextTick();
        expect(markRead).toHaveBeenCalledTimes(2);
    } finally {
        runner.stop();
        receiveDesktopShown(true);
    }
});
