import { LIVE_MAILBOX_MAX, type LiveSeat, type LiveSeatState, type LiveSignal, type LiveWireSeat } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";

// ONE SEAT OF A LIVE CALL as this sandbox holds it. A seat of its own keeps what the others' browsers said to it until its
// browser has read it (`mailbox`), so a stream that drops and opens again misses nothing; one at a contact keeps what is to
// go there until that sandbox has been rung.

export interface Seat {
    readonly id: string;
    state: LiveSeatState;
    // The sandbox it belongs to, by name.
    readonly sandbox: string;
    // The contact it is reached over from here; undefined for a seat of this sandbox.
    readonly contact: string | undefined;
    // Who sits there, in their own words, and for a seat of this sandbox their email, which goes no further.
    name: string | undefined;
    person: string | undefined;
    // Why its contact could not be rung.
    reason: string | undefined;
    // When somebody sat down, and when they left.
    since: number | undefined;
    until: number | undefined;
    // What was said to it, and how many of the oldest were let go: a stream names what it read by the count from the start.
    readonly mailbox: LiveSignal[];
    dropped: number;
    // The streams reading it now, and the wait that gives the seat up once none is.
    readonly readers: Set<() => void>;
    idle: ReturnType<typeof setTimeout> | undefined;
}

export const seatOf = (made: Pick<Seat, "id" | "state" | "sandbox" | "contact"> & Partial<Pick<Seat, "name" | "person" | "since">>): Seat => ({
    name: undefined,
    person: undefined,
    since: undefined,
    ...made,
    reason: undefined,
    until: undefined,
    mailbox: [],
    dropped: 0,
    readers: new Set(),
    idle: undefined,
});

/** Leaves something for whoever sits there, and tells the streams reading it. */
export const leaveAt = (seat: Seat, signals: readonly LiveSignal[]): void => {
    seat.mailbox.push(...signals);
    const over = seat.mailbox.length - LIVE_MAILBOX_MAX;
    if (over > 0) {
        seat.mailbox.splice(0, over);
        seat.dropped += over;
    }
    for (const told of seat.readers) {
        told();
    }
};

/** What a stream that read `after` of a seat's signals has not read, and how many there are in all. */
export const unreadAt = (seat: Seat, after: number): { readonly signals: readonly LiveSignal[]; readonly read: number } => ({
    signals: seat.mailbox.slice(Math.max(0, after - seat.dropped)),
    read: seat.dropped + seat.mailbox.length,
});

export const wireSeat = (seat: Seat): LiveWireSeat => ({ id: seat.id, state: seat.state, sandbox: seat.sandbox, ...opt("name", seat.name) });

/** A seat as its reader is shown it: `mine` for one they sit in, in whichever window. */
export const shownSeat = (seat: Seat, reader: string): LiveSeat => ({
    ...wireSeat(seat),
    ...opt("contact", seat.contact),
    ...opt("reason", seat.reason),
    ...opt("mine", seat.person === reader && seat.state === "in" ? true : undefined),
});

/** Sets where a seat stands, noting when somebody sat down or got up. */
export const stand = (seat: Seat, state: LiveSeatState, now: number): void => {
    if (state === "in" && seat.state !== "in") {
        seat.since = now;
    }
    if (seat.state === "in" && state !== "in") {
        seat.until = now;
    }
    seat.state = state;
};
