import type { LiveLog, S2sContact, S2sContactTask, S2sThread, S2sThreadMessage, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { noticeTone } from "./contactsView";

// THE CONTACTS PAGE AS A MESSENGER: one conversation per contact, the way
// a chat app lists people rather than threads. The daemon keeps threads, each with an optional subject; here every thread
// with a contact is merged into one timeline, a subject drawn as a topic line where its thread takes over, and the tasks
// the contact handed this sandbox stand in it as cards at the moment they were asked. Pure, so each rule is tested by
// value (conversations.test.ts).

/** Someone this sandbox talks with: a contact, or the sender a thread names that is no contact (one from before contacts, or removed). */
export interface ChatPartner {
    /** The contact's id here, which is also what a thread names it by. */
    readonly id: string;
    readonly name: string;
    /** The contact row, once the contacts are read and hold one: whom a reply goes to, and what its Info shows. */
    readonly contact: S2sContact | undefined;
    /**
     * It is no contact here: the contacts are read and none of them is it. Never said before they are, when a missing
     * row only means nobody has looked: that called every contact a stranger while the page opened (2026-12-24).
     */
    readonly gone: boolean;
    /** When anything last happened with it: a message either way, a task asked or moved, or the contact made. */
    readonly lastAt: number;
    /** The last thing said, and by which side, for the row's second line. */
    readonly last: S2sThreadSummary[`last`] | undefined;
    readonly unread: number;
    readonly undelivered: number;
    /** Tasks it handed this sandbox that wait for the owner's Allow. */
    readonly waiting: number;
    /** Its key changed with no proof, or a notice nobody read asks for a look (a key vouched only by DNS, a removal). */
    readonly attention: boolean;
}

export interface ChatList {
    /** Sandboxes asking to be a contact, oldest first: the longest kept waiting leads. */
    readonly requests: readonly S2sContact[];
    /** Everyone else, the most recently active first; blocked contacts are Settings' to list. */
    readonly partners: readonly ChatPartner[];
}

const newest = (...moments: readonly (number | undefined)[]): number => Math.max(0, ...moments.filter((at) => at !== undefined));

/** The contacts page's list: requests first, then each partner by its latest activity. `read` is undefined until the contacts are. */
export const chatList = (read: readonly S2sContact[] | undefined, threads: readonly S2sThreadSummary[], tasks: readonly S2sContactTask[]): ChatList => {
    const contacts = read ?? [];
    const byPartner = Map.groupBy(threads, (thread) => thread.contact);
    const tasksBy = Map.groupBy(tasks, (task) => task.contact);
    const partnerOf = (id: string, name: string, contact: S2sContact | undefined): ChatPartner => {
        const own = byPartner.get(id) ?? [];
        const latest = own.toSorted((a, b) => b.last.at - a.last.at)[0];
        const handed = tasksBy.get(id) ?? [];
        return {
            id,
            name,
            contact,
            gone: read !== undefined && contact === undefined,
            lastAt: newest(latest?.last.at, ...handed.map((task) => task.updatedAt), contact?.createdAt),
            last: latest?.last,
            unread: own.reduce((sum, thread) => sum + thread.unread, 0),
            undelivered: own.reduce((sum, thread) => sum + thread.undelivered, 0),
            waiting: handed.filter((task) => task.state === `held`).length,
            attention: contact !== undefined && (contact.state === `key-changed` || contact.notices.some((notice) => !notice.seen && noticeTone(notice) === `warning`)),
        };
    };
    const known = new Set(contacts.map((contact) => contact.id));
    const listed = contacts.filter((contact) => contact.state !== `pending-in` && contact.state !== `blocked`).map((contact) => partnerOf(contact.id, contact.name, contact));
    // A thread whose sender is no contact row still has a conversation: a sender from before contacts, one removed, or,
    // until the contacts are read, any of them.
    const strangers = [...byPartner.entries()]
        .filter(([id]) => !known.has(id))
        .map(([id, own]) => partnerOf(id, own[0]?.contactName ?? id, undefined));
    return {
        requests: contacts.filter((contact) => contact.state === `pending-in`).toSorted((a, b) => a.createdAt - b.createdAt),
        partners: [...listed, ...strangers].toSorted((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name)),
    };
};

/** The partners whose name or address holds the words typed, every one for none. */
export const findPartners = (partners: readonly ChatPartner[], words: string): readonly ChatPartner[] => {
    const wanted = words.trim().toLowerCase();
    return wanted === `` ? partners : partners.filter((partner) => [partner.name, partner.contact?.address ?? ``].some((field) => field.toLowerCase().includes(wanted)));
};

/** Whether it can be written to, as far as is known: only the contacts, once read, say it cannot. Until then a send is the daemon's to take or refuse. */
export const takesMessages = (partner: Pick<ChatPartner, `contact` | `gone`>): boolean => !partner.gone && (partner.contact === undefined || partner.contact.state === `accepted`);

/** What waits on the reader in one conversation: its unread messages and the tasks waiting for an Allow. */
export const partnerBadge = (partner: Pick<ChatPartner, `unread` | `waiting`>): number => partner.unread + partner.waiting;

// ONE CONTACT'S TIMELINE.

export type TimelineEntry =
    | { readonly kind: `day`; readonly key: string; readonly day: number }
    /** Where what the reader had not seen begins, as it stood when the conversation was opened. */
    | { readonly kind: `unread`; readonly key: string }
    /** Where another thread takes over: its subject, or none when one without a subject follows one with. */
    | { readonly kind: `topic`; readonly key: string; readonly subject: string | undefined }
    | {
          readonly kind: `message`;
          readonly key: string;
          readonly message: S2sThreadMessage;
          /** It opens a run from its side: who wrote it and when are said here. */
          readonly opens: boolean;
          /** It ends its run: how a sent run stands is said here. */
          readonly closes: boolean;
          /** Which chats here heard it is said under it: once for messages in a row that the same ones heard. */
          readonly heard: boolean;
          /** The message it answers, when that is not the one right before it. */
          readonly answers: S2sThreadMessage | undefined;
          /** For one sent: the contact has read it, or a later one. */
          readonly read: boolean;
      }
    /** A call the two had, or one nobody took. */
    | { readonly kind: `call`; readonly key: string; readonly at: number; readonly direction: S2sThreadMessage[`direction`]; readonly log: LiveLog }
    | { readonly kind: `task`; readonly key: string; readonly task: S2sContactTask };

/** When a message happened, for the order it is read in: when it arrived here, or, for one sent, when it was sent. */
export const momentOf = (message: S2sThreadMessage): number => message.receivedAt ?? message.sentAt;
const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
// Two messages from one side this close together, by the same sender, read as one run.
const RUN_GAP_MS = 10 * 60_000;

// A report, a vouch or a key change says what it is at its head, so none of them runs on from the message before.
const sameSender = (a: S2sThreadMessage, b: S2sThreadMessage): boolean =>
    a.direction === b.direction && a.kind === `message` && b.kind === `message` && a.as === b.as && a.fromChat === b.fromChat && a.toChat === b.toChat && JSON.stringify(a.by ?? null) === JSON.stringify(b.by ?? null);

// Whether a thread taking over from another is headed. One with a subject is, by it; one without only when it follows one
// with, so its messages are not read as that topic's, and only where no other line already stands between them.
const headsThread = (subject: string | undefined, before: string | undefined, last: TimelineEntry[`kind`] | undefined): boolean =>
    subject !== undefined || (before !== undefined && last !== `day` && last !== `unread`);

// Who heard a message and whether it got there, as one word to compare two by.
const hearersOf = ({ heardBy = [] }: S2sThreadMessage): string => heardBy.map(({ chat, how }) => `${chat}${how === `held` ? `!` : ``}`).join(` `);

// A run ends where the next entry is not its next message; who heard it is said there, and wherever the next one had others.
const withRunsClosed = (entries: readonly TimelineEntry[]): TimelineEntry[] =>
    entries.map((entry, at) => {
        const next = entries[at + 1];
        return entry.kind === `message` && next?.kind === `message` && !next.opens
            ? { ...entry, closes: false, heard: entry.heard && hearersOf(entry.message) !== hearersOf(next.message) }
            : entry;
    });

// The message one answers, when it is here and is not the one right above it, which needs no quote.
const answeredBy = (message: S2sThreadMessage, above: string | undefined, byId: ReadonlyMap<string, S2sThreadMessage>): S2sThreadMessage | undefined =>
    message.replyTo === undefined || message.replyTo === above ? undefined : byId.get(message.replyTo);

const opensRun = (previous: S2sThreadMessage | undefined, message: S2sThreadMessage): boolean =>
    previous === undefined || !sameSender(previous, message) || momentOf(message) - momentOf(previous) >= RUN_GAP_MS;

/**
 * Every thread with one contact and the tasks it handed this sandbox, as one timeline, oldest first: a day heading where
 * the day changes, a topic line where another thread takes over (its subject, or none after one with), a line where what
 * the reader had not seen begins (`unreadFrom`, a message's id; none over the timeline's first, which has nothing to
 * stand apart from), and each message with where it stands in its run (its side, sender, kind or thread changed, or ten
 * minutes passed), what it answers, and, for one sent, whether the contact read it. A call is a line of its own.
 */
export const timelineOf = (threads: readonly S2sThread[], tasks: readonly S2sContactTask[], unreadFrom?: string): TimelineEntry[] => {
    const subjects = new Map(threads.map((thread) => [thread.thread.id, thread.thread.subject]));
    const byId = new Map(threads.flatMap((thread) => thread.messages.map((message) => [message.id, message])));
    type Moment = { readonly at: number; readonly message: S2sThreadMessage } | { readonly at: number; readonly task: S2sContactTask };
    const moments: Moment[] = [
        ...threads.flatMap((thread) => thread.messages.map((message) => ({ at: momentOf(message), message }))),
        ...tasks.map((task) => ({ at: task.askedAt, task })),
    ].toSorted((a, b) => a.at - b.at);

    const entries: TimelineEntry[] = [];
    let day: number | undefined;
    let previous: S2sThreadMessage | undefined;
    let thread: string | undefined;
    // The message just above, whatever run or thread it is of.
    let above: string | undefined;
    for (const moment of moments) {
        const today = midnight(moment.at);
        if (today !== day) {
            day = today;
            previous = undefined;
            entries.push({ kind: `day`, key: `day-${today}`, day: today });
        }
        if (`task` in moment) {
            previous = undefined;
            entries.push({ kind: `task`, key: `task-${moment.task.contact}/${moment.task.requestId}`, task: moment.task });
            continue;
        }
        const { message } = moment;
        const subject = subjects.get(message.thread);
        if (message.id === unreadFrom && above !== undefined) {
            previous = undefined;
            entries.push({ kind: `unread`, key: `unread` });
        }
        if (message.thread !== thread) {
            if (headsThread(subject, subjects.get(thread ?? ``), entries.at(-1)?.kind)) {
                entries.push({ kind: `topic`, key: `topic-${message.id}`, subject });
            }
            thread = message.thread;
            previous = undefined;
        }
        if (message.call !== undefined) {
            previous = undefined;
            entries.push({ kind: `call`, key: message.id, at: message.sentAt, direction: message.direction, log: message.call });
            above = message.id;
            continue;
        }
        entries.push({
            kind: `message`,
            key: message.id,
            message,
            opens: opensRun(previous, message),
            closes: true,
            heard: (message.heardBy ?? []).length > 0,
            answers: answeredBy(message, above, byId),
            read: message.direction === `out` && message.readAt !== undefined,
        });
        previous = message;
        above = message.id;
    }
    return withRunsClosed(entries);
};

/** The first message received and not yet read, across a contact's threads: where the reader left off. */
export const firstUnreadOf = (threads: readonly S2sThread[]): S2sThreadMessage | undefined =>
    threads
        .flatMap((thread) => thread.messages)
        .filter((message) => message.direction === `in` && !message.read)
        .toSorted((a, b) => momentOf(a) - momentOf(b))[0];

/** Who here sent a run of messages, said over it: an agent (linked to its conversation) or another person. */
export interface ByLine {
    readonly text: string;
    /** The agent's own page, for one an agent's turn sent. */
    readonly to?: string;
}

/** The thread a reply goes into: the one with the latest activity, so a conversation carries on where it was. */
export const replyThread = (threads: readonly S2sThreadSummary[]): string | undefined => threads.toSorted((a, b) => b.last.at - a.last.at)[0]?.id;

/** The contact's threads with something unread: what opening its conversation marks read. */
export const unreadThreadsOf = (threads: readonly S2sThread[]): { id: string; last: string }[] =>
    threads.flatMap(({ thread, messages }) => {
        const last = messages.findLast((message) => message.direction === `in` && !message.read);
        return last === undefined ? [] : [{ id: thread.id, last: last.id }];
    });
