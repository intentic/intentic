import { createPhoneBook, type PhoneHolderAsk, type PhoneNamed, PLACE_MS, WAIT_MS } from "@intentic/sandbox-contract/policy/phone-lease-book";
import type { SessionTimer } from "../sensor-sessions.js";

// ONE PHONE, MANY AGENTS (2026-12-26). An Android phone attached to a computer has one screen, and in two weeks 36
// conversations took turns on the owner's with a shell script one of them had written, while others tapped into each
// other's work. So the sandbox lends the phone: the first conversation to use it holds it, another's call waits in line,
// and one that waited in vain is told who has it and until when. Kept in memory: a daemon restart ends the turns that
// held a phone, and its leases with them. The rules are one book's (policy/phone-lease-book.ts in
// @intentic/sandbox-contract), which the computer's daemon keeps too.
//
// (2026-12-26) BETWEEN SANDBOXES. Two sandboxes linked to the same computer could still tap on its phone at once, so the
// computer's daemon lends it to one sandbox at a time by the same rules (`remote`, hosts/android/phone-remote.ts), and
// this line stays in front of it for this sandbox's own conversations: the conversation whose turn it is here takes the
// phone there before its call goes. Another sandbox holding it, the call waits in line here as it would behind a
// conversation of this sandbox, first in this line, asking the computer's daemon again every RETRY_MS; and if its wait
// ends in vain it is told that a conversation in another sandbox has it, never which. No answer from the computer's
// daemon (none advertises the lease, an older one, a slow or a lost link) lends the phone as before it existed.

export type { PhoneNamed } from "@intentic/sandbox-contract/policy/phone-lease-book";
export { IDLE_MS, PLACE_MS, SHARED_MS, WAIT_MS } from "@intentic/sandbox-contract/policy/phone-lease-book";

export interface PhoneAsk extends PhoneNamed {
    readonly conversationId: string;
    /** The longest this call may keep the phone busy, which the lease outlasts. */
    readonly busyMs: number;
}

/** Somebody else's hold on the phone, as a caller that waited is told of it. */
export interface PhoneBusy {
    /** The conversation that has it; undefined where a conversation in another sandbox has it. */
    readonly by: string | undefined;
    readonly since: number;
    readonly until: number;
    /** How many conversations are in line before the caller. */
    readonly ahead: number;
    /** Until when the caller's own place in line is kept. */
    readonly placeUntil: number;
}

/** The computer's daemon's answer to taking a phone for this sandbox: lent, or another sandbox has it. */
export type RemotePhone = { readonly lent: true } | { readonly lent: false; readonly heldForMs: number; readonly freeInMs: number; readonly ahead: number };

/** The lease on a phone between sandboxes, which the computer it is attached to keeps. Never throws. */
export interface RemotePhones {
    /** Undefined where the computer's daemon cannot be asked or did not answer in time: the phone is lent as before. */
    readonly take: (ask: PhoneAsk) => Promise<RemotePhone | undefined>;
    /** Gives the phone back there: nobody here holds it or waits for it any more. */
    readonly release: (phone: PhoneNamed) => void;
}

export interface PhoneLeases {
    /** Lends the phone to the caller, waiting in line up to `WAIT_MS`; answers who has it when that passes, undefined once it is the caller's. */
    readonly take: (ask: PhoneAsk) => Promise<PhoneBusy | undefined>;
    /** Gives back every phone the conversation holds and every place in line it has: its turn is over. */
    readonly release: (conversationId: string) => void;
}

/** How often a call another sandbox's hold keeps waiting asks the computer's daemon again. */
export const RETRY_MS = 5_000;

const holderAsk = (ask: PhoneAsk): PhoneHolderAsk => ({ machine: ask.machine, serial: ask.serial, holder: ask.conversationId, busyMs: ask.busyMs });

export const createPhoneLeases = ({ now, timer, remote }: { readonly now: () => number; readonly timer: SessionTimer; readonly remote?: RemotePhones | undefined }): PhoneLeases => {
    const book = createPhoneBook();
    // The calls waiting now, keyed by machine so a release on one computer never wakes waiters on another.
    const waiting = new Map<string, Set<() => void>>();
    const changed = (machine?: string): void => {
        if (machine !== undefined) {
            const set = waiting.get(machine);
            if (set !== undefined) {
                for (const wake of set) {
                    wake();
                }
            }
            return;
        }
        for (const set of waiting.values()) {
            for (const wake of set) {
                wake();
            }
        }
    };

    // Whether the phone is the caller's to have here, decided at once: a call refused here takes its place in line in the
    // same tick, so a release meanwhile is not missed.
    const lendHere = (ask: PhoneAsk): boolean => {
        const { lent, ended } = book.lend(holderAsk(ask), now());
        if (ended) {
            changed(ask.machine);
        }
        return lent;
    };

    // The phone the caller's to have, here and then at its computer: lent, or not, with the other sandbox's hold that
    // kept it where that is what did, and when it was said.
    type Tried = { readonly lent: boolean; readonly elsewhere?: { readonly at: number; readonly busy: RemotePhone & { lent: false } } };
    const NOT_HERE: Tried = { lent: false };
    const lendThere = async (ask: PhoneAsk): Promise<Tried> => {
        const held = holderAsk(ask);
        if (remote === undefined) {
            return { lent: true };
        }
        const there = await remote.take(ask);
        if (there === undefined || there.lent) {
            return { lent: true };
        }
        // Another sandbox has it: not this conversation's after all, which keeps its place at the head of this line.
        book.giveBack(held);
        book.place(held, Number.POSITIVE_INFINITY, true);
        changed(ask.machine);
        return { lent: false, elsewhere: { at: now(), busy: there } };
    };

    // Until something changes on `machine`, or `ms` pass.
    const nextChange = async (machine: string, ms: number): Promise<void> => {
        await new Promise<void>((resolve) => {
            let set = waiting.get(machine);
            if (set === undefined) {
                set = new Set();
                waiting.set(machine, set);
            }
            const done = (): void => {
                cancel();
                set.delete(done);
                if (set.size === 0 && waiting.get(machine) === set) {
                    waiting.delete(machine);
                }
                resolve();
            };
            const cancel = timer(Math.max(1, ms), done);
            set.add(done);
        });
    };

    return {
        take: async (ask) => {
            let tried = lendHere(ask) ? await lendThere(ask) : NOT_HERE;
            if (tried.lent) {
                return undefined;
            }
            const held = holderAsk(ask);
            const until = now() + WAIT_MS;
            book.place(held, Number.POSITIVE_INFINITY);
            for (;;) {
                // A hold and a place in line end by time too, which nothing announces; another sandbox's hold is asked after.
                const holder = book.holderOf(ask);
                const ends = [until, ...(holder === undefined ? [] : [book.endOf(holder)]), ...book.line(ask).map((place) => place.until)];
                if (tried.elsewhere !== undefined) {
                    ends.push(now() + RETRY_MS);
                }
                await nextChange(ask.machine, Math.min(...ends) - now());
                if (!book.placed(held)) {
                    // The caller's turn ended while its call waited: nobody reads this answer, and the phone is not lent to it.
                    return { by: ask.conversationId, since: now(), until: now(), ahead: 0, placeUntil: now() };
                }
                tried = lendHere(ask) ? await lendThere(ask) : NOT_HERE;
                if (tried.lent) {
                    return undefined;
                }
                if (now() >= until) {
                    break;
                }
            }
            const placeUntil = now() + PLACE_MS;
            book.place(held, placeUntil);
            const line = book.line(ask);
            const before = line.findIndex((place) => place.holder === ask.conversationId);
            const holder = book.holderOf(ask);
            const elsewhere = tried.elsewhere;
            if (holder === undefined && elsewhere !== undefined) {
                const { at, busy } = elsewhere;
                return { by: undefined, since: at - busy.heldForMs, until: at + busy.freeInMs, ahead: busy.ahead, placeUntil };
            }
            // Free, but kept for whoever is first in line, who has not come back for it yet.
            const [first] = line;
            return holder === undefined
                ? {
                      by: first?.holder ?? ask.conversationId,
                      since: now(),
                      until: Math.min(first?.until ?? now(), placeUntil),
                      ahead: before,
                      placeUntil,
                  }
                : { by: holder.holder, since: holder.since, until: book.endOf(holder), ahead: before, placeUntil };
        },
        release: (conversationId) => {
            const { held, changed: any } = book.release(conversationId);
            if (!any) {
                return;
            }
            changed();
            // A phone nobody here holds or waits for any more is given back at its computer too; one that passes to the
            // next conversation here stays this sandbox's there.
            for (const phone of held) {
                if (!book.wanted(phone, now())) {
                    remote?.release(phone);
                }
            }
        },
    };
};
