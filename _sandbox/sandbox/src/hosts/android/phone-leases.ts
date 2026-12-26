import type { SessionTimer } from "../sensor-sessions.js";

// ONE PHONE, MANY AGENTS (2026-12-26). An Android phone attached to a computer has one screen, and in two weeks 36
// conversations took turns on the owner's with a shell script one of them had written, while others tapped into each
// other's work. So the sandbox lends the phone: the first conversation to use it holds it, another's call waits in line,
// and one that waited in vain is told who has it and until when. Kept in memory: a daemon restart ends the turns that
// held a phone, and its leases with them.

/** The phone a call is for: the computer it is attached to, and its serial, absent for a call that names none (the only one attached). */
export interface PhoneNamed {
    readonly machine: string;
    readonly serial: string | undefined;
}

export interface PhoneAsk extends PhoneNamed {
    readonly conversationId: string;
    /** The longest this call may keep the phone busy, which the lease outlasts. */
    readonly busyMs: number;
}

/** Somebody else's hold on the phone, as a caller that waited is told of it. */
export interface PhoneBusy {
    readonly by: string;
    readonly since: number;
    readonly until: number;
    /** How many conversations are in line before the caller. */
    readonly ahead: number;
    /** Until when the caller's own place in line is kept. */
    readonly placeUntil: number;
}

export interface PhoneLeases {
    /** Lends the phone to the caller, waiting in line up to `WAIT_MS`; answers who has it when that passes, undefined once it is the caller's. */
    readonly take: (ask: PhoneAsk) => Promise<PhoneBusy | undefined>;
    /** Gives back every phone the conversation holds and every place in line it has: its turn is over. */
    readonly release: (conversationId: string) => void;
}

// How long a phone stays lent after its holder's last call ended at the latest. 9 in 10 of the audit's gaps between two
// phone calls of one conversation were under 2 minutes; one that builds for longer takes the phone again when it is back.
export const IDLE_MS = 3 * 60_000;
/** How long one conversation keeps a phone others are waiting for. */
export const SHARED_MS = 15 * 60_000;
/** How long one call waits in line before it answers who has the phone. */
export const WAIT_MS = 2 * 60_000;
/** How long a place in line outlasts the call that waited in it. */
export const PLACE_MS = 2 * 60_000;

interface Lease extends PhoneNamed {
    readonly conversationId: string;
    readonly since: number;
    // When its last call is over at the latest.
    readonly busyUntil: number;
}

interface Place extends PhoneNamed {
    readonly conversationId: string;
    // Infinity while a call of its waits.
    readonly until: number;
}

// A call that names no serial is about the only phone attached, so it is about whichever one is lent there.
const samePhone = (a: PhoneNamed, b: PhoneNamed): boolean =>
    a.machine === b.machine && (a.serial === undefined || b.serial === undefined || a.serial === b.serial);

export const createPhoneLeases = ({ now, timer }: { readonly now: () => number; readonly timer: SessionTimer }): PhoneLeases => {
    let leases: readonly Lease[] = [];
    // In order: whoever came first is lent the phone first.
    let line: readonly Place[] = [];
    // The calls waiting now, woken by every change that could make a phone theirs.
    const waiting = new Set<() => void>();
    const changed = (): void => {
        for (const wake of waiting) {
            wake();
        }
    };
    const inLine = (ask: PhoneNamed): readonly Place[] => line.filter((place) => samePhone(place, ask));
    const placeOf = (ask: PhoneAsk): Place | undefined => inLine(ask).find((place) => place.conversationId === ask.conversationId);
    const wanted = (lease: Lease): boolean => inLine(lease).some((place) => place.conversationId !== lease.conversationId);
    // When a hold ends: its holder has gone quiet, or its share of a phone others wait for is over, never in the middle of a call.
    const endOf = (lease: Lease): number => {
        const quiet = lease.busyUntil + IDLE_MS;
        return wanted(lease) ? Math.min(quiet, Math.max(lease.since + SHARED_MS, lease.busyUntil)) : quiet;
    };

    // Lends the phone if it is the caller's to have now: theirs already with its share left, or free with nobody before them.
    const lend = (ask: PhoneAsk): boolean => {
        const at = now();
        line = line.filter((place) => place.until > at);
        leases = leases.filter((lease) => endOf(lease) > at);
        const own = leases.find((lease) => samePhone(lease, ask) && lease.conversationId === ask.conversationId);
        const { machine, conversationId } = ask;
        const busyUntil = at + ask.busyMs;
        if (own !== undefined && !(wanted(own) && at >= own.since + SHARED_MS)) {
            leases = leases.map((lease) =>
                lease === own ? { ...own, serial: own.serial ?? ask.serial, busyUntil: Math.max(own.busyUntil, busyUntil) } : lease,
            );
            return true;
        }
        if (own !== undefined) {
            leases = leases.filter((lease) => lease !== own);
            changed();
        }
        const first = inLine(ask)[0];
        if (leases.some((lease) => samePhone(lease, ask)) || (first !== undefined && first.conversationId !== conversationId)) {
            return false;
        }
        line = line.filter((place) => !(samePhone(place, ask) && place.conversationId === conversationId));
        leases = [...leases, { machine, serial: ask.serial, conversationId, since: at, busyUntil }];
        return true;
    };

    const setPlace = (ask: PhoneAsk, until: number): void => {
        const { machine, serial, conversationId } = ask;
        const place = { machine, serial, conversationId, until };
        const held = placeOf(ask);
        line = held === undefined ? [...line, place] : line.map((each) => (each === held ? place : each));
    };

    // Until something changes, or `ms` pass.
    const nextChange = async (ms: number): Promise<void> => {
        await new Promise<void>((resolve) => {
            const done = (): void => {
                cancel();
                waiting.delete(done);
                resolve();
            };
            const cancel = timer(Math.max(1, ms), done);
            waiting.add(done);
        });
    };

    return {
        take: async (ask) => {
            if (lend(ask)) {
                return undefined;
            }
            const until = now() + WAIT_MS;
            setPlace(ask, Number.POSITIVE_INFINITY);
            for (;;) {
                // A hold and a place in line end by time too, which nothing announces.
                const ends = [until, ...leases.filter((lease) => samePhone(lease, ask)).map(endOf), ...inLine(ask).map((place) => place.until)];
                await nextChange(Math.min(...ends) - now());
                if (placeOf(ask) === undefined) {
                    // The caller's turn ended while its call waited: nobody reads this answer, and the phone is not lent to it.
                    return { by: ask.conversationId, since: now(), until: now(), ahead: 0, placeUntil: now() };
                }
                if (lend(ask)) {
                    return undefined;
                }
                if (now() >= until) {
                    break;
                }
            }
            const placeUntil = now() + PLACE_MS;
            setPlace(ask, placeUntil);
            const before = inLine(ask).findIndex((place) => place.conversationId === ask.conversationId);
            const holder = leases.find((lease) => samePhone(lease, ask));
            // Free, but kept for whoever is first in line, who has not come back for it yet.
            const [first] = inLine(ask);
            return holder === undefined
                ? {
                      by: first?.conversationId ?? ask.conversationId,
                      since: now(),
                      until: Math.min(first?.until ?? now(), placeUntil),
                      ahead: before,
                      placeUntil,
                  }
                : { by: holder.conversationId, since: holder.since, until: endOf(holder), ahead: before, placeUntil };
        },
        release: (conversationId) => {
            const held = leases.length + line.length;
            leases = leases.filter((lease) => lease.conversationId !== conversationId);
            line = line.filter((place) => place.conversationId !== conversationId);
            if (leases.length + line.length !== held) {
                changed();
            }
        },
    };
};
