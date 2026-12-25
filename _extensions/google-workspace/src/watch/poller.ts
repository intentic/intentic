import { serialLock, SingleFlight } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { catchUp, type GatewayCtx, type ListenerMessage, receivedFrom } from "@intentic/connector-runtime";
import { type InputParameter, mailSender } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Connection } from "../google/accounts.js";
import { type GmailMessage, addressOf, nameOf, parseMessage } from "../google/gmail-message.js";
import { GoogleApiError, call } from "../google/request.js";
import type { Session } from "../google/session.js";
import { type Watermark, pruneAnnounced, readWatermark, watermarkPath, writeWatermark } from "./watermark.js";

// Watches a Google account by polling, since Gmail's push notifications need a public HTTPS endpoint a sandbox lacks.
// Mail rides Gmail's own `history.list` cursor, so any length of downtime is answered in one call. Calendar has no such
// cursor, so it's a window instead: list what starts soon, remember what's already announced.

export interface WatcherOptions {
    readonly mailIntervalMs?: number;
    readonly calendarIntervalMs?: number;
    readonly lookaheadMs?: number;
}

const MAIL_INTERVAL_MS = 60_000;
const CALENDAR_INTERVAL_MS = 120_000;
// How far ahead a meeting is announced: long enough to be useful, short enough to still be actionable.
const LOOKAHEAD_MS = 10 * 60_000;
// Announced events are kept an hour past their start, comfortably longer than any window that could resurface them.
const ANNOUNCED_KEEP_MS = 60 * 60_000;
const EXCERPT = 600;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3";

interface HistoryPage {
    readonly history?: readonly {
        readonly messagesAdded?: readonly { readonly message?: { readonly id?: string; readonly labelIds?: string[] } }[];
    }[];
    readonly historyId?: string;
}

interface WatchedEvent {
    readonly id: string;
    readonly summary?: string;
    readonly location?: string;
    readonly htmlLink?: string;
    readonly hangoutLink?: string;
    readonly start?: { readonly dateTime?: string };
    readonly end?: { readonly dateTime?: string };
    readonly organizer?: { readonly email?: string };
    readonly attendees?: readonly { readonly email?: string; readonly responseStatus?: string }[];
}

// New INBOX message ids since a cursor, plus the cursor to store next. A 404 means Gmail aged the cursor out; the
// caller re-baselines.
export const newMessageIds = (pages: readonly HistoryPage[]): string[] => {
    const ids = new Set<string>();
    for (const page of pages) {
        for (const change of page.history ?? []) {
            for (const added of change.messagesAdded ?? []) {
                const message = added.message;
                if (message?.id !== undefined && (message.labelIds ?? []).includes("INBOX")) {
                    ids.add(message.id);
                }
            }
        }
    }
    return [...ids];
};

// Whether this account is an actual addressee rather than one of fifty on a list.
export const addressedTo = (email: string, to: string): boolean =>
    to
        .split(",")
        .map((entry) => addressOf(entry).toLowerCase())
        .includes(email.toLowerCase());

// Who invited the account: a claim, since an invitation names whichever organizer its sender wrote. Its own events came from
// nobody else.
const organizerOf = (event: WatchedEvent, own: string): InputParameter[] => {
    const address = event.organizer?.email;
    return address === undefined || address.toLowerCase() === own.toLowerCase() ? [] : mailSender({ address, verified: false });
};

// A message deleted, or moved out of reach, since Gmail listed it has nothing left to tell, and a cursor Gmail aged out
// answers the same; every other failure is the next poll's to try again.
const undefinedIfGone = (error: unknown): undefined => {
    if (error instanceof GoogleApiError && error.status === 404) {
        return undefined;
    }
    throw error;
};

const mailMessage = (connection: Connection, raw: GmailMessage): ListenerMessage => {
    const message = parseMessage(raw);
    const sender = { address: addressOf(message.from), name: nameOf(message.from) };
    return {
        provider: "google",
        type: "mail",
        id: message.id,
        channelId: "INBOX",
        author: { id: sender.address, name: sender.name },
        content: `${message.subject === "" ? "(no subject)" : message.subject}\n\n${(raw.snippet ?? message.text).slice(0, EXCERPT)}`,
        mentioned: addressedTo(connection.email, message.to),
        timestamp: new Date(Number(raw.internalDate ?? Date.now())).toISOString(),
        parameters: receivedFrom(sender, "google", raw.payload?.headers ?? []),
        extra: {
            account: connection.name,
            messageId: message.id,
            threadId: message.threadId,
            from: message.from,
            to: message.to,
            subject: message.subject,
            labels: message.labels,
            attachments: message.attachments.map((attachment) => attachment.filename),
        },
    };
};

const eventMessage = (connection: Connection, event: WatchedEvent, start: string, now: number): ListenerMessage => ({
    provider: "google",
    type: "event",
    id: event.id,
    channelId: "primary",
    author: { id: event.organizer?.email ?? connection.email, name: event.organizer?.email ?? connection.email },
    content: [
        event.summary ?? "(no title)",
        `starts ${start}`,
        ...(event.location === undefined ? [] : [`at ${event.location}`]),
        ...(event.hangoutLink === undefined ? [] : [event.hangoutLink]),
    ].join(" — "),
    timestamp: new Date(now).toISOString(),
    parameters: organizerOf(event, connection.email),
    extra: {
        account: connection.name,
        eventId: event.id,
        calendarId: "primary",
        start,
        end: event.end?.dateTime,
        location: event.location,
        meet: event.hangoutLink,
        link: event.htmlLink,
        attendees: (event.attendees ?? []).map((attendee) => attendee.email).filter((email) => email !== undefined),
    },
});

export interface Watcher {
    readonly stop: () => void;
    readonly alive: () => boolean;
}

// Each kind's beat, while the watcher runs.
const beats = (options: WatcherOptions, mail: () => void, calendar: () => void): ReturnType<typeof setInterval>[] => [
    // allow(product-polling): Gmail pushes only through a Cloud Pub/Sub topic of the owner's own project; read against a
    // history watermark, and only while an automation listens (the gateway holds no connection otherwise).
    setInterval(mail, options.mailIntervalMs ?? MAIL_INTERVAL_MS),
    // allow(product-polling): Calendar's push channel needs a public HTTPS address registered with Google; read against a
    // sync token, and only while an automation listens.
    setInterval(calendar, options.calendarIntervalMs ?? CALENDAR_INTERVAL_MS),
];

export const startWatcher = (
    ctx: GatewayCtx,
    connection: Connection,
    session: Session,
    onFatal: (detail: string) => void,
    options: WatcherOptions = {},
): Watcher => {
    const path = watermarkPath(ctx.api.stateDir, connection.name);
    let mark: Watermark = {};
    let running = true;
    let loaded = false;

    // Both polls read and write one file: a turn each, or an older mark could land over a newer one. A write takes the
    // mark as it stands when its turn comes.
    const file = serialLock();
    const save = async (next: Watermark): Promise<void> => {
        mark = next;
        await file(() => writeWatermark(path, mark));
    };
    const load = (): Promise<void> =>
        file(async () => {
            if (loaded) {
                return;
            }
            mark = await readWatermark(path, (detail) => ctx.log.warn({ account: connection.name, path, detail }, "google watch mark unreadable; re-baselining from now"));
            loaded = true;
        });

    // An auth failure won't come right on its own (dead refresh token, withdrawn delegation, narrowed scopes);
    // reporting it fatal stops this connection from repeating the same rejected question every minute.
    const guard = async (what: string, work: () => Promise<void>): Promise<void> => {
        try {
            await work();
        } catch (error) {
            const message = errorMessage(error);
            // A poll the watcher was stopped under says nothing about the connection opened since.
            if (!running) {
                return;
            }
            if (error instanceof GoogleApiError && (error.status === 401 || error.status === 403)) {
                onFatal(message);
                running = false;
                return;
            }
            ctx.log.warn({ err: error, account: connection.name }, `google ${what} poll failed`);
        }
    };

    const tellMail = async (id: string): Promise<void> => {
        const raw = await call<GmailMessage>(session, {
            url: `${GMAIL}/messages/${encodeURIComponent(id)}`,
            query: { format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date", "Authentication-Results"] },
        }).catch(undefinedIfGone);
        if (raw !== undefined) {
            await ctx.daemon.dispatch(mailMessage(connection, raw));
        }
    };

    const pollMail = async (): Promise<void> => {
        if (mark.historyId === undefined) {
            // First run, or an aged-out cursor: baseline and announce nothing, since older mail already had its chance.
            const profile = await call<{ historyId?: string }>(session, { url: `${GMAIL}/profile` });
            await save({ ...mark, ...(profile.historyId === undefined ? {} : { historyId: profile.historyId }) });
            return;
        }
        const pages: HistoryPage[] = [];
        let pageToken: string | undefined;
        let cursor = mark.historyId;
        do {
            const page = await call<HistoryPage & { nextPageToken?: string }>(session, {
                url: `${GMAIL}/history`,
                query: { startHistoryId: mark.historyId, historyTypes: "messageAdded", labelId: "INBOX", pageToken, maxResults: 500 },
            }).catch(undefinedIfGone);
            if (page === undefined) {
                ctx.log.info({ account: connection.name }, "gmail history cursor expired, re-baselining");
                // Dropped, not blanked: the next tick's no-cursor branch takes a fresh baseline from the account.
                await save(mark.announced === undefined ? {} : { announced: mark.announced });
                return;
            }
            pages.push(page);
            cursor = page.historyId ?? cursor;
            pageToken = page.nextPageToken;
        } while (pageToken !== undefined);
        // The cursor moves only once its whole batch was told; until then what was told is kept beside it, so a failure
        // half-way loses no mail and repeats none.
        const done = await catchUp({
            found: newMessageIds(pages),
            idOf: (id) => id,
            told: mark.told ?? [],
            tell: tellMail,
            save: (told) => save({ ...mark, told }),
            onSkipped: (skipped) => ctx.log.warn({ account: connection.name, skipped }, "gmail catch-up capped to the newest messages"),
            running: () => running,
        });
        if (done) {
            const { told: _told, ...rest } = mark;
            await save({ ...rest, historyId: cursor });
        }
    };

    const pollCalendar = async (): Promise<void> => {
        const now = Date.now();
        const lookahead = options.lookaheadMs ?? LOOKAHEAD_MS;
        const found = await call<{ items?: WatchedEvent[] }>(session, {
            url: `${CALENDAR}/calendars/primary/events`,
            query: {
                timeMin: new Date(now).toISOString(),
                timeMax: new Date(now + lookahead).toISOString(),
                singleEvents: true,
                orderBy: "startTime",
                maxResults: 20,
            },
        });
        const announced = { ...pruneAnnounced(mark.announced ?? {}, now, ANNOUNCED_KEEP_MS) };
        for (const event of found.items ?? []) {
            const start = event.start?.dateTime;
            // All-day entries have no `dateTime` and never "start" at a moment worth waking for.
            if (start === undefined || announced[event.id] !== undefined) {
                continue;
            }
            await ctx.daemon.dispatch(eventMessage(connection, event, start, now));
            // Kept as each is told, so a failure on a later one does not tell this one again.
            announced[event.id] = start;
            await save({ ...mark, announced });
        }
        await save({ ...mark, announced });
    };

    // One poll of each kind at a time: a poll slower than its interval would otherwise run beside the next against the
    // same watermark and dispatch the same mail twice. A tick that finds its kind still running joins it instead.
    const inFlight = new SingleFlight<"mail" | "calendar", void>();

    // The mark is read under the guard: a read that failed is logged and retried next tick, never polled past.
    const pollOnce = async (what: "mail" | "calendar", poll: () => Promise<void>): Promise<void> => {
        await guard(what, async () => {
            await load();
            await poll();
        });
    };

    const tick = (what: "mail" | "calendar", poll: () => Promise<void>): Promise<void> => {
        if (!running) {
            return Promise.resolve();
        }
        return inFlight.run(what, () => pollOnce(what, poll));
    };

    const timers = beats(options, () => void tick("mail", pollMail), () => void tick("calendar", pollCalendar));
    // Runs once immediately rather than waiting a minute, so a connection added mid-conversation starts watching now.
    void tick("mail", pollMail);
    void tick("calendar", pollCalendar);

    return {
        stop: () => {
            running = false;
            for (const timer of timers) {
                clearInterval(timer);
            }
        },
        alive: () => running,
    };
};
