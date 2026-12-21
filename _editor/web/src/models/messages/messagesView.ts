import type {
    S2sGrants,
    S2sGrantsUpdate,
    S2sContact,
    S2sContactNotice,
    S2sContactTask,
    S2sThreadMessage,
    S2sThreadsList,
    S2sThreadSummary,
} from "@intentic/sandbox-contract/schemas/s2s";

// What the Messages page and Settings ▸ Messages draw, worked out from what the daemon answers, with nothing of Vue in it:
// the rail tile's badge, a contact's tasks, how a sent message stands, the blocked contacts, and a fingerprint in groups a
// person can read aloud. The conversations themselves are conversations.ts. Pure, so each rule is tested by value
// (messagesView.test.ts).

/** Threads with something unread in them: what the tab's badge and the sandbox's attention count, not the messages. */
export const unreadThreads = (threads: readonly S2sThreadSummary[]): number => threads.filter((thread) => thread.unread > 0).length;

/** Tasks contacts handed this sandbox that wait for the owner's Allow, oldest first: the longest kept waiting leads. */
export const waitingTasks = (tasks: readonly S2sContactTask[]): S2sContactTask[] =>
    tasks.filter((task) => task.state === `held`).toSorted((a, b) => a.askedAt - b.askedAt);

/** The Contacts part's badge: contact requests waiting on a person here, and contact tasks waiting for the owner. */
export const contactsBadge = (requests: number, tasks: readonly S2sContactTask[]): number => requests + waitingTasks(tasks).length;

/** The tab's badge: threads with something unread, contact requests waiting on a person here, and contact tasks waiting. */
export const messagesBadge = (list: S2sThreadsList | undefined, tasks: readonly S2sContactTask[] = []): number =>
    (list === undefined ? 0 : unreadThreads(list.threads)) + contactsBadge(list?.requests ?? 0, tasks);

// A contact's tasks in the order a person reads them: what waits on them first, then what runs, then what settled, each
// newest first.
const rankOf = (task: S2sContactTask): number => (task.state === `held` ? 0 : task.state === `running` ? 1 : 2);
export const tasksOfContact = (tasks: readonly S2sContactTask[], contact: string): S2sContactTask[] =>
    tasks.filter((task) => task.contact === contact).toSorted((a, b) => rankOf(a) - rankOf(b) || b.askedAt - a.askedAt);

/** What a task is called on its row: its title, or the first line of its words; undefined when it carries neither. */
export const taskName = (task: S2sContactTask): string | undefined => {
    const title = task.title?.trim();
    if (title !== undefined && title !== ``) {
        return title;
    }
    const line = task.task
        ?.split(`\n`)
        .map((each) => each.trim())
        .find((each) => each !== ``);
    return line === undefined ? undefined : line.length > TASK_NAME_MAX ? `${line.slice(0, TASK_NAME_MAX - 1)}…` : line;
};
const TASK_NAME_MAX = 120;

/** How a sent message stands, as the mark under it says: the daemon's own state, or none for one received. */
export type DeliveryMark = `queued` | `sent` | `undelivered` | undefined;
export const deliveryMark = (message: S2sThreadMessage): DeliveryMark => (message.direction === `out` ? (message.delivery?.state ?? `sent`) : undefined);

/**
 * A received message a reader may give to an agent: a contact's own words or its report. The rest of a thread (a
 * request, a key change, a receipt, a task's traffic, an attestation) is the app's to settle, by the controls drawn on it.
 */
export const givenToAgent = (message: Pick<S2sThreadMessage, `direction` | `kind`>): boolean =>
    message.direction === `in` && (message.kind === `message` || message.kind === `report`);

export interface ContactSections {
    readonly waiting: S2sContact[];
    readonly known: S2sContact[];
    readonly blocked: S2sContact[];
}

/** Contact requests waiting on a person here, oldest first, then every other contact, by name; blocked ones last. */
export const contactSections = (contacts: readonly S2sContact[]): ContactSections => {
    const byName = (a: S2sContact, b: S2sContact): number => a.name.localeCompare(b.name) || a.address.localeCompare(b.address);
    return {
        waiting: contacts.filter((contact) => contact.state === `pending-in`).toSorted((a, b) => a.createdAt - b.createdAt),
        known: contacts.filter((contact) => contact.state !== `pending-in` && contact.state !== `blocked`).toSorted(byName),
        blocked: contacts.filter((contact) => contact.state === `blocked`).toSorted(byName),
    };
};

/** The notices a person has not read, newest first: what a contact's row raises. */
export const unseenNotices = (contact: S2sContact): S2sContactNotice[] => contact.notices.filter((notice) => !notice.seen).toSorted((a, b) => b.at - a.at);

/** A notice is a warning when it asks the reader to look: a new key vouched for only by DNS, or a removal. */
export const noticeTone = (notice: S2sContactNotice): `info` | `warning` => (notice.kind === `rekeyed-by-domain` || notice.kind === `removed` ? `warning` : `info`);

/**
 * A fingerprint as a person compares it aloud: its prefix, then the 52 characters in groups of four, thirteen groups.
 * Any other string comes back whole as one group, so a fingerprint this build does not know is never cut wrongly.
 */
export interface FingerprintGroups {
    readonly prefix: string;
    readonly groups: readonly string[];
}
export const fingerprintGroups = (fingerprint: string): FingerprintGroups => {
    const colon = fingerprint.indexOf(`:`);
    if (colon < 0) {
        return { prefix: ``, groups: [fingerprint] };
    }
    const body = fingerprint.slice(colon + 1);
    return { prefix: fingerprint.slice(0, colon + 1), groups: body.match(/.{1,4}/gu) ?? [] };
};

/** The short form a row names a key by: the prefix and the first two groups, enough to tell two apart at a glance. */
export const shortFingerprint = (fingerprint: string): string => {
    const { prefix, groups } = fingerprintGroups(fingerprint);
    return groups.length <= 2 ? fingerprint : `${prefix}${groups.slice(0, 2).join(` `)}…`;
};

/** Grants with a change laid over them, as the daemon applies one: each field given replaced, `task: null` and `files: null` taking those away. */
export const withGrants = (grants: S2sGrants, change: S2sGrantsUpdate): S2sGrants => {
    const next: S2sGrants = {
        message: change.message ?? grants.message,
        report: change.report ?? grants.report,
        records: change.records ?? grants.records,
        operate: change.operate ?? grants.operate,
        wake: change.wake ?? grants.wake,
    };
    const task = change.task === undefined ? grants.task : change.task;
    if (task !== null && task !== undefined) {
        next.task = task;
    }
    const files = change.files === undefined ? grants.files : change.files;
    if (files !== null && files !== undefined) {
        next.files = files;
    }
    return next;
};
