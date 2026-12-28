import { type PresenceReport, UNTOUCHED_AFTER_MS } from "@intentic/sandbox-contract/schemas/logs";
import type { PresenceUser } from "@intentic/sandbox-contract/events/system-events";
import type { Caller, VerifiedIdentity } from "../auth/auth.js";
import { present } from "../opt.js";

// Live connections keyed by clientId, removed in the stream's finally; no TTL sweep needed.
const entries = new Map<string, PresenceUser>();
const listeners = new Set<(users: PresenceUser[]) => void>();

/* WHEN A PERSON WAS LAST AT AN EDITOR (2026-11-26). Connected is not the same as used: an editor left open in a
   background tab, or on screen overnight, holds its connection for as long as the browser runs, and the machine's sleep
   for memory must not read that as somebody at work (device/sandbox-rounds/memory-relief in @intentic/machine). The
   editor already says which it is, as it changes and never on a timer: `idle` is its window off screen, `away` its window
   on screen and untouched for ten minutes (usePresence.ts, inputAway.ts). A connection is a person at work while neither
   holds; a fresh one is, until its first report says otherwise, so a report that went missing reads as somebody there. */
const atWork = (user: PresenceUser): boolean => !user.idle && user.away !== true;

// When the last connection with a person at it stopped being one (off screen, untouched, or closed), 0 for none this boot.
let leftAt = 0;
// And the last moment a person can have touched one. The same, but for a window left on screen, which says so only once it
// has gone untouched for UNTOUCHED_AFTER_MS: that long is taken back off, so a wait counted from here is the wait the
// owner chose rather than ten minutes more.
let touchedAt = 0;

// When each person last had an editor on screen, by lowercased email, and whether it was a phone's: what a push waits from
// (push/pace/pace.ts), since an editor just covered is not yet somebody who left. Nobody's before this boot.
export interface LastLooked {
    readonly at: number;
    readonly handheld: boolean;
}
const looked = new Map<string, LastLooked>();
const handhelds = new Set<string>();
const stoppedLooking = (user: PresenceUser): void => {
    looked.set(user.email.toLowerCase(), { at: Date.now(), handheld: handhelds.has(user.clientId) });
};
export const lastLooked = (email: string): LastLooked | undefined => looked.get(email.toLowerCase());

// The Android app's core (mobile-core net/mod.rs), or a phone's browser.
const HANDHELD = /\bIntenticAndroid\b|\bMobile\b/;
export const isHandheld = (userAgent: string | undefined): boolean => userAgent !== undefined && HANDHELD.test(userAgent);

// Broadcasts the full roster on every change; snapshots are small enough that reconnects just take the latest frame, no
// diffing.
const broadcast = (): void => {
    const users = [...entries.values()];
    for (const listener of listeners) {
        listener(users);
    }
};

export const registerPresence = (clientId: string, identity: Caller, handheld = false): (() => void) => {
    if (handheld) {
        handhelds.add(clientId);
    }
    entries.set(clientId, {
        clientId,
        email: identity.email,
        tier: identity.tier,
        idle: false,
        ...present({ name: identity.name, picture: identity.picture }),
    });
    broadcast();
    return () => {
        const entry = entries.get(clientId);
        if (entry !== undefined && atWork(entry)) {
            leftAt = Date.now();
            touchedAt = leftAt;
        }
        if (entry?.idle === false) {
            stoppedLooking(entry);
        }
        handhelds.delete(clientId);
        entries.delete(clientId);
        broadcast();
    };
};

// Replaces the activity fields whole (absent clears them). Drops an unknown clientId (a stale report racing reconnect)
// and one owned by another member's connection, so nobody can repaint someone else's state.
export const updatePresence = (identity: VerifiedIdentity, report: PresenceReport): void => {
    const entry = entries.get(report.clientId);
    if (entry === undefined || entry.email !== identity.email) {
        return;
    }
    if (atWork(entry) && (report.idle || report.away === true)) {
        leftAt = Date.now();
        touchedAt = Math.max(touchedAt, report.away === true ? leftAt - UNTOUCHED_AFTER_MS : leftAt);
    }
    if (!entry.idle && report.idle) {
        stoppedLooking(entry);
    }
    entries.set(report.clientId, {
        clientId: entry.clientId,
        email: entry.email,
        tier: entry.tier,
        idle: report.idle,
        ...(report.away === true ? { away: true } : {}),
        ...present({ name: entry.name, picture: entry.picture, view: report.view, sessionId: report.sessionId, path: report.path }),
    });
    broadcast();
};

// True when nobody is watching: the push rule for a device that names no member (registered before devices were tied
// to members, or by a caller with no identity), which one present member still silences.
export const idleEverywhere = (): boolean => [...entries.values()].every((user) => user.idle);

// Who is watching right now, a connected tab not idle, by lowercased email: push skips each one's own devices only.
export const presentMembers = (): ReadonlySet<string> =>
    new Set([...entries.values()].filter((user) => !user.idle).map((user) => user.email.toLowerCase()));

// Live /events connections, not idleEverywhere: an idle tab is still a person who expects the workspace to stay alive.
export const connectedCount = (): number => entries.size;

// The last moment a person was at an editor connected here: `now` while one is, else when the last one stopped being.
// Coarse by as much as the editor's away window (ten untouched minutes are reported at their end), and never early.
export const editorActiveAt = (now: number = Date.now()): number => ([...entries.values()].some(atWork) ? now : leftAt);

// When this daemon began: nobody having been at an editor since then is no longer than the daemon has been listening,
// so a restart with nobody connected does not read as hours of absence.
const STARTED_AT = Date.now();

/** How long nobody has touched an editor: 0 while somebody is at one, else since the last touch (or this boot). */
export const editorQuietMs = (now: number = Date.now()): number =>
    [...entries.values()].some(atWork) ? 0 : Math.max(0, now - Math.max(touchedAt, STARTED_AT));

// The people actually at the editor right now, by the name they go by, once each: a tab on screen that somebody has
// touched in the last few minutes (`away` is a tab left on screen untouched). What a restart that waits for a quiet
// moment will not happen under (bootstrap/restart/quiet-now.ts), but for the person who asked for it (`except`, their email).
export const peopleAtEditor = (except?: string): string[] => {
    const people = new Map([...entries.values()].filter(atWork).map((user) => [user.email.toLowerCase(), user.name ?? user.email] as const));
    if (except !== undefined) {
        people.delete(except.toLowerCase());
    }
    return [...people.values()];
};

// Immediate snapshot on subscribe, so a fresh /events connection paints the roster without waiting for the next change.
export const subscribePresence = (listener: (users: PresenceUser[]) => void): (() => void) => {
    listeners.add(listener);
    listener([...entries.values()]);
    return () => listeners.delete(listener);
};

/** Hears every change in who is at an editor from here on, without the snapshot it stands at now. Answers the unsubscribe. */
export const editorVisits = (listener: () => void): (() => void) => {
    let opened = false;
    const stop = subscribePresence(() => {
        if (opened) {
            listener();
        }
    });
    opened = true;
    return stop;
};

// Runs what `start` starts while an editor is connected: from the first connection (now, if one already is) until the
// last one closes, and again from the next. Answers the unsubscribe, which stops it too. For work worth doing only while
// somebody is there to see it.
export const whilePresent = (start: () => () => void): (() => void) => {
    let stop: (() => void) | undefined;
    const unsubscribe = subscribePresence(() => {
        if (entries.size === 0) {
            stop?.();
            stop = undefined;
            return;
        }
        stop ??= start();
    });
    return () => {
        unsubscribe();
        stop?.();
        stop = undefined;
    };
};
