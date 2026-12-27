import { randomUUID } from "node:crypto";
import { type Periodic, sleep, startPeriodic } from "@intentic/base/async";
import {
    LIVE_BEAT_MS,
    LIVE_RING_MS,
    LIVE_SEAT_GRACE_MS,
    LIVE_SEATS_MAX,
    LIVE_SIGNALS_MAX,
    LIVE_SILENT_MS,
    type LiveCall,
    type LiveFrame,
    type LiveInvite,
    type LiveJoin,
    type LiveSeated,
    type LiveSignal,
    type LiveStart,
    type LiveWireSeat,
    type S2sCallAnswer,
    type S2sCallInput,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { windowLimiter } from "../admission.js";
import type { CallContact, CallResult } from "../calls/call-client.js";
import type { CallHandlers } from "../calls/call-door.js";
import type { ContactRow, ContactsStore } from "../contacts/contacts-store.js";
import { type Ended, endedOf } from "./live-log.js";
import { leaveAt, type Seat, seatOf, shownSeat, stand, unreadAt, wireSeat } from "./live-seat.js";

/* THE LIVE CALLS HERE (schemas/s2s-live.ts), in memory alone. The sound and the pictures go from browser to browser; this
 * keeps who sits where and hands on what connects them.
 *
 * - A call started here is HOSTED: this sandbox rings each contact, keeps the one true list of seats, tells every contact
 *   it rang when that list moves, and hands signals between any two seats, whose sandboxes may not know each other.
 * - A call that rang here is a GUEST's: the list is the host's, taken as it is told, and everything said goes to the host.
 *
 * A host that restarts forgets its calls, and nothing is written down to prevent it: the people in one are connected to each
 * other and go on talking. Their sandboxes learn it from the next beat (`lost`), and only a newcomer could not join.
 *
 * Nothing a contact says is taken on its word: it speaks for seats of its own alone, about calls it was rung into or
 * rang here, and a signal is handed only to a seat of that same call. */

// How long one word to another sandbox may take, and how long before a contact that did not answer is rung again.
const SAY_MS = 10_000;
const RING_AGAIN_MS = 3_000;
// Calls held at once, and how many one contact may ring in a minute: past either it is refused, not queued.
const CALLS_MAX = 32;
const RINGS_PER_MINUTE = 10;
const CALLS_PER_CONTACT = 4;
// A quiet stream says it is there this often, so a proxy keeps it open and the browser knows it is.
const STREAM_BEAT_MS = 10_000;
// How long a call that is over can still be read by whoever sat in it: one that ended before its window had opened a stream,
// or while the stream was down, says how it came out all the same.
const PAST_MS = 60_000;

/** A person at this sandbox, as they sit in a call: their email stays here, their name is what the others see. */
export interface LivePerson {
    readonly email: string;
    readonly name: string;
}

/** What went wrong, in words for whoever asked, with the status it is answered with. */
export class LiveRefusal extends Error {
    constructor(
        readonly status: 403 | 404 | 409 | 429 | 502,
        message: string,
    ) {
        super(message);
    }
}

export interface LiveDeps {
    readonly call: CallContact;
    readonly contacts: Pick<ContactsStore, "get">;
    // This sandbox's own name, which the others see beside its people's.
    readonly name: () => Promise<string>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Something a window shows moved.
    readonly changed: () => void;
    // Starts a contact's sandbox that did not answer, where it lets this one.
    readonly wake: (row: ContactRow) => Promise<void>;
    // It rings here for a contact's people, and it stopped: answered, or nobody took it.
    readonly rings: (row: ContactRow, call: LiveRinging) => void;
    readonly quiet: (call: LiveRinging, how: "answered" | "missed" | "declined") => void;
    // How a call came out for one contact, for the line it leaves in their conversation.
    readonly ended: (ended: Ended) => Promise<void>;
}

export interface LiveRinging {
    readonly id: string;
    readonly contact: string;
    readonly by: string;
    readonly video: boolean;
    readonly until: number;
}

// The seat that rings here, on a guest, until somebody takes it.
interface Ring {
    readonly seat: string;
    readonly until: number;
    readonly timer: ReturnType<typeof setTimeout>;
}

export interface Held {
    readonly id: string;
    readonly host: boolean;
    // Whose conversation it stands in: the contact that rang here, or the first one rung.
    readonly contact: string;
    // Every contact rung from here, or the host.
    readonly contacts: Set<string>;
    readonly by: string;
    readonly video: boolean;
    readonly startedAt: number;
    readonly seats: Map<string, Seat>;
    ring: Ring | undefined;
    // Turned away here, which is what its line says if nobody joins after all.
    declined: boolean;
    // Its line is in the conversation already (a guest nobody of which took it, while the others talk on).
    told: boolean;
    // On the host: the contacts it rang through to, and when each was last heard from.
    readonly rung: Set<string>;
    readonly heard: Map<string, number>;
    beat: Periodic | undefined;
    // Set once it is over; its streams say so and end.
    over: "ended" | "lost" | undefined;
}

export interface LiveCalls {
    readonly list: (reader: string, shows: (contact: string) => boolean) => readonly LiveCall[];
    // One going on, or over a moment ago.
    readonly get: (id: string) => Held | undefined;
    readonly start: (who: LivePerson, input: LiveStart) => Promise<LiveSeated>;
    readonly invite: (who: LivePerson, id: string, input: LiveInvite) => Promise<LiveSeated>;
    readonly join: (who: LivePerson, id: string, input: LiveJoin) => Promise<LiveSeated>;
    readonly decline: (id: string) => Promise<void>;
    readonly say: (who: LivePerson, id: string, seat: string, signals: readonly LiveSignal[]) => Promise<void>;
    readonly leave: (who: LivePerson, id: string, seat: string) => Promise<void>;
    readonly watch: (who: LivePerson, id: string, seat: string, after: number, signal: AbortSignal | undefined) => AsyncGenerator<LiveFrame>;
    // The calls door's half: what a contact asks.
    readonly handlers: CallHandlers;
}

const OK: S2sCallAnswer = { status: 200, body: { ok: true } };
const refused = (status: number, error: string): S2sCallAnswer => ({ status, body: { error } });
const GONE = refused(404, "this sandbox knows no such call: it is over");

const inCall = (call: Held): Seat[] => [...call.seats.values()].filter((seat) => seat.state === "in");
const ringing = (call: Held): Seat[] => [...call.seats.values()].filter((seat) => seat.state === "ringing");
/** Whether a call is a person's to see and join: one with nobody but contacts they may use, or one they sit in already. */
export const openTo = (call: Held, reader: string, usable: (contact: string) => boolean): boolean =>
    [...call.contacts].every(usable) || inCall(call).some((seat) => seat.person === reader);
const nameOf = (row: ContactRow): string => row.name ?? row.document.name;
// Whether the other sandbox itself said it knows no such call, and not the network that it is not there: only its own
// answer carries a body.
const saysGone = (answer: CallResult<"live.say" | "live.join">): boolean => !answer.ok && answer.status === 404 && answer.body !== undefined;

/** Why a contact cannot be called, or undefined: calls go both ways over the `message` grant, so both sides must give it. */
const uncallable = (row: ContactRow): string | undefined => {
    if (row.state !== "accepted") {
        return `${nameOf(row)} is not a contact both sides agreed to`;
    }
    if (!row.grants.message) {
        return `${nameOf(row)} may not send messages here, so its answer could not come back`;
    }
    return row.theirGrants?.message === false ? `${nameOf(row)} takes no messages from this sandbox` : undefined;
};

export const createLiveCalls = (deps: LiveDeps): LiveCalls => {
    const calls = new Map<string, Held>();
    const past = new Map<string, Held>();
    const perMinute = windowLimiter(deps.now, 60_000);

    /* TELLING: the windows here, and the sandboxes in the call. */

    // Every stream here is woken; each reads for itself what moved.
    const stir = (call: Held): void => {
        for (const seat of call.seats.values()) {
            for (const told of seat.readers) {
                told();
            }
        }
        deps.changed();
    };

    const tell = async <M extends "live.ring" | "live.join" | "live.say" | "live.seats">(contact: string, method: M, input: S2sCallInput<M>): Promise<CallResult<M>> => {
        const row = await deps.contacts.get(contact);
        return row === undefined ? { ok: false, status: 404, message: "it is no contact here any more" } : deps.call(row, method, input, AbortSignal.timeout(SAY_MS));
    };

    // The host's list as it stands, to every contact rung through to.
    const tellSeats = (call: Held, ended = false): void => {
        const seats = [...call.seats.values()].map(wireSeat);
        for (const contact of call.rung) {
            void tell(contact, "live.seats", { call: call.id, seats, ...opt("ended", ended ? true : undefined) });
        }
    };

    /* ENDING */

    const outcomeFor = async (call: Held, contact: string): Promise<void> => {
        const row = await deps.contacts.get(contact);
        if (row !== undefined) {
            await deps.ended(endedOf(call, row, deps.now()));
        }
    };

    const quiet = (call: Held, how: "answered" | "missed" | "declined"): void => {
        const { ring } = call;
        if (ring !== undefined) {
            clearTimeout(ring.timer);
            call.ring = undefined;
            deps.quiet({ id: call.id, contact: call.contact, by: call.by, video: call.video, until: ring.until }, how);
        }
    };

    const finish = (call: Held, how: "ended" | "lost"): void => {
        if (call.over !== undefined) {
            return;
        }
        call.over = how;
        call.beat?.dispose();
        quiet(call, call.declined ? "declined" : "missed");
        for (const seat of call.seats.values()) {
            clearTimeout(seat.idle);
            if (seat.state === "in") {
                stand(seat, "left", deps.now());
            }
        }
        calls.delete(call.id);
        past.set(call.id, call);
        setTimeout(() => past.delete(call.id), PAST_MS).unref();
        if (call.host) {
            tellSeats(call, true);
        }
        stir(call);
        const contacts = call.told ? [] : [...call.contacts];
        void Promise.all(contacts.map((contact) => outcomeFor(call, contact))).catch((error: Error) => deps.logger.warn({ err: error, call: call.id }, "live: a call left no line in its conversation"));
    };

    // On the host, after any seat moved: over once nobody is left to talk to, else told to everyone in it.
    const settle = (call: Held): void => {
        const here = inCall(call).length;
        if (here === 0 || (here === 1 && ringing(call).length === 0)) {
            finish(call, "ended");
            return;
        }
        tellSeats(call);
        stir(call);
    };

    /* RINGING OUT, the host's */

    const ringOut = async (call: Held, seat: Seat, row: ContactRow, by: string): Promise<void> => {
        const until = deps.now() + LIVE_RING_MS;
        const rings = (): boolean => call.over === undefined && seat.state === "ringing";
        const missed = setTimeout(() => {
            if (rings()) {
                stand(seat, call.rung.has(row.id) ? "missed" : "unreachable", deps.now());
                settle(call);
            }
        }, LIVE_RING_MS);
        missed.unref();
        let knocked = false;
        // allow(product-polling): a sandbox waking up tells nobody when it can be rung; for as long as the call rings.
        while (rings() && deps.now() < until) {
            // Whatever was said to the seat by now goes with the ring; the rest follows once it rang.
            const signals = unreadAt(seat, 0).signals.slice(0, LIVE_SIGNALS_MAX);
            const answer = await deps.call(
                row,
                "live.ring",
                { call: call.id, seat: seat.id, by, video: call.video, seats: [...call.seats.values()].map(wireSeat), signals },
                AbortSignal.timeout(SAY_MS),
            );
            if (answer.ok) {
                call.rung.add(row.id);
                call.heard.set(row.id, deps.now());
                if (call.over !== undefined || !rings()) {
                    // It was hung up, or given up on, while the ring was on its way.
                    void tell(row.id, "live.seats", { call: call.id, seats: [...call.seats.values()].map(wireSeat), ...opt("ended", call.over === undefined ? undefined : true) });
                    return;
                }
                const later = unreadAt(seat, signals.length).signals;
                for (let at = 0; at < later.length; at += LIVE_SIGNALS_MAX) {
                    void tell(row.id, "live.say", { call: call.id, signals: later.slice(at, at + LIVE_SIGNALS_MAX) });
                }
                deps.changed();
                return;
            }
            const outdated = answer.code === "unknown_kind" || answer.status === 501;
            seat.reason = (outdated ? `${nameOf(row)} runs a build from before calls` : answer.message).slice(0, 300);
            if (outdated || (answer.status !== 0 && answer.status < 500 && answer.status !== 404)) {
                clearTimeout(missed);
                if (rings()) {
                    stand(seat, "unreachable", deps.now());
                    settle(call);
                }
                return;
            }
            if (!knocked) {
                // Asleep, perhaps: started once, then rung again until it answers or the ring is over.
                knocked = true;
                void deps.wake(row);
            }
            await sleep(RING_AGAIN_MS, { unref: true });
        }
    };

    // A seat for each contact asked, ringing, with the caller's offer waiting in it.
    const ringEach = async (call: Held, from: Seat, by: string, asked: LiveStart["ring"]): Promise<void> => {
        const rows = await Promise.all(
            asked.map(async ({ contact }) => {
                const row = await deps.contacts.get(contact);
                const problem = row === undefined ? `no contact ${contact} here` : uncallable(row);
                if (row === undefined || problem !== undefined) {
                    throw new LiveRefusal(row === undefined ? 404 : 409, problem ?? "");
                }
                return row;
            }),
        );
        const already = rows.find((row, index) => rows.findIndex((each) => each.id === row.id) !== index || ringing(call).some((seat) => seat.contact === row.id));
        if (already !== undefined) {
            throw new LiveRefusal(409, `${nameOf(already)} is being rung already`);
        }
        if (inCall(call).length + ringing(call).length + rows.length > LIVE_SEATS_MAX) {
            throw new LiveRefusal(409, `at most ${LIVE_SEATS_MAX} are in one call`);
        }
        rows.forEach((row, index) => {
            const seat = seatOf({ id: randomUUID(), state: "ringing", sandbox: row.document.name.slice(0, 120), contact: row.id });
            const sdp = asked[index]?.sdp;
            if (sdp !== undefined) {
                leaveAt(seat, [{ kind: "offer", from: from.id, to: seat.id, seq: 0, sdp }]);
            }
            call.seats.set(seat.id, seat);
            call.contacts.add(row.id);
            void ringOut(call, seat, row, by).catch((error: Error) => deps.logger.warn({ err: error, call: call.id }, "live: ringing a contact failed"));
        });
    };

    /* SEATS OF THIS SANDBOX */

    const seated = (call: Held, seat: Seat): LiveSeated => ({ seat: seat.id, call: shown(call, seat.person ?? "") });

    const giveUp = async (call: Held, seat: Seat): Promise<void> => {
        if (seat.state !== "in" || call.over !== undefined) {
            return;
        }
        clearTimeout(seat.idle);
        stand(seat, "left", deps.now());
        if (call.host) {
            settle(call);
            return;
        }
        stir(call);
        await tell(call.contact, "live.say", { call: call.id, left: seat.id });
    };

    // Given up unless a stream reads it before the grace is over.
    const awaitReader = (call: Held, seat: Seat): void => {
        clearTimeout(seat.idle);
        seat.idle = setTimeout(() => void giveUp(call, seat), LIVE_SEAT_GRACE_MS);
        seat.idle.unref();
    };

    const sit = (call: Held, seat: Seat, who: LivePerson): void => {
        seat.name = who.name;
        seat.person = who.email;
        stand(seat, "in", deps.now());
        awaitReader(call, seat);
    };

    // As if nobody had sat there: they answered, and the host did not seat them.
    const unsit = (seat: Seat): void => {
        clearTimeout(seat.idle);
        stand(seat, "missed", deps.now());
        seat.name = undefined;
        seat.person = undefined;
        seat.since = undefined;
        seat.until = undefined;
    };

    /* HANDING ON what one browser says to another. */

    // Whether every signal went on: to a seat here, or to the sandbox the next step is at.
    const handOn = async (call: Held, signals: readonly LiveSignal[]): Promise<boolean> => {
        const away = new Map<string, LiveSignal[]>();
        for (const signal of signals) {
            const to = call.seats.get(signal.to);
            if (to === undefined) {
                return false;
            }
            const waits = to.contact !== undefined && call.host && !call.rung.has(to.contact);
            if (to.contact === undefined || waits) {
                leaveAt(to, [signal]);
            } else {
                away.set(to.contact, [...(away.get(to.contact) ?? []), signal]);
            }
        }
        const sent = await Promise.all([...away].map(([contact, theirs]) => tell(contact, "live.say", { call: call.id, signals: theirs })));
        return sent.every((answer) => answer.ok);
    };

    /* THE GUEST'S HALF */

    // The host's list taken as this sandbox's own: its own seats keep who sits in them, the rest are reached over the host.
    const takeSeats = (call: Held, seats: readonly LiveWireSeat[]): void => {
        for (const told of seats) {
            const held = call.seats.get(told.id);
            if (held === undefined) {
                call.seats.set(told.id, seatOf({ id: told.id, state: told.state, sandbox: told.sandbox, contact: call.contact, name: told.name, ...opt("since", told.state === "in" ? deps.now() : undefined) }));
            } else if (held.person === undefined) {
                stand(held, told.state, deps.now());
                held.name = told.name;
            }
        }
    };

    // Nobody here took it while it rang: its line says so now, though the others may talk on and one here may still join.
    const unanswered = (call: Held): void => {
        quiet(call, call.declined ? "declined" : "missed");
        if (!call.told && ![...call.seats.values()].some((seat) => seat.person !== undefined)) {
            call.told = true;
            void outcomeFor(call, call.contact).catch((error: Error) => deps.logger.warn({ err: error, call: call.id }, "live: a missed call left no line in its conversation"));
        }
        stir(call);
    };

    const beat = async (call: Held): Promise<void> => {
        if (call.host) {
            const silent = deps.now() - LIVE_SILENT_MS;
            const gone = inCall(call).filter((seat) => seat.contact !== undefined && (call.heard.get(seat.contact) ?? 0) < silent);
            if (gone.length > 0) {
                gone.forEach((seat) => stand(seat, "left", deps.now()));
                settle(call);
            }
            return;
        }
        const answer = await tell(call.contact, "live.say", { call: call.id });
        if (saysGone(answer)) {
            finish(call, "lost");
        }
    };

    const hold = (call: Omit<Held, "over" | "beat" | "declined" | "told" | "ring" | "rung" | "heard" | "contacts" | "seats">): Held => {
        if (calls.size >= CALLS_MAX) {
            throw new LiveRefusal(429, `this sandbox is in ${CALLS_MAX} calls already`);
        }
        const held: Held = { ...call, contacts: new Set([call.contact]), seats: new Map(), ring: undefined, declined: false, told: false, rung: new Set(), heard: new Map(), beat: undefined, over: undefined };
        // allow(product-polling): a guest tells its host it still holds the call, which nothing else would say; only while a call is on.
        held.beat = startPeriodic({
            everyMs: LIVE_BEAT_MS,
            run: () => beat(held),
            onError: (error) => deps.logger.warn({ err: error, call: held.id }, "live: a call's beat failed"),
        });
        calls.set(held.id, held);
        return held;
    };

    const rung = async (row: ContactRow, input: S2sCallInput<"live.ring">): Promise<S2sCallAnswer> => {
        const problem = uncallable(row);
        if (problem !== undefined) {
            return refused(403, problem);
        }
        const known = calls.get(input.call);
        if (known !== undefined && (known.host || known.contact !== row.id)) {
            return refused(409, "a call by that id is held here already");
        }
        if (known?.ring !== undefined && known.ring.seat !== input.seat) {
            return refused(409, "that call rings here already");
        }
        if (perMinute(row.id, RINGS_PER_MINUTE) || (known === undefined && [...calls.values()].filter((call) => !call.host && call.contact === row.id).length >= CALLS_PER_CONTACT)) {
            return refused(429, `too many calls from ${nameOf(row)} at once: at most ${RINGS_PER_MINUTE} a minute, ${CALLS_PER_CONTACT} going on`);
        }
        const call = known ?? hold({ id: input.call, host: false, contact: row.id, by: input.by, video: input.video, startedAt: deps.now() });
        takeSeats(call, input.seats.filter((seat) => seat.id !== input.seat));
        if (call.ring?.seat === input.seat || call.seats.has(input.seat)) {
            // The same ring again: its first answer was lost.
            return OK;
        }
        const seat = seatOf({ id: input.seat, state: "ringing", sandbox: (await deps.name()).slice(0, 120), contact: undefined });
        leaveAt(seat, input.signals.filter((signal) => signal.to === seat.id && signal.from !== seat.id));
        call.seats.set(seat.id, seat);
        const until = deps.now() + LIVE_RING_MS;
        const timer = setTimeout(() => {
            stand(seat, "missed", deps.now());
            unanswered(call);
        }, LIVE_RING_MS);
        timer.unref();
        call.ring = { seat: seat.id, until, timer };
        call.declined = false;
        deps.rings(row, { id: call.id, contact: row.id, by: input.by, video: input.video, until });
        stir(call);
        return OK;
    };

    // On the guest: the host's list moved.
    const seatsTold = async (row: ContactRow, input: S2sCallInput<"live.seats">): Promise<S2sCallAnswer> => {
        const call = calls.get(input.call);
        if (call === undefined || call.host || call.contact !== row.id) {
            return GONE;
        }
        takeSeats(call, input.seats);
        if (input.ended === true) {
            finish(call, "ended");
            return OK;
        }
        if (call.ring !== undefined && call.seats.get(call.ring.seat)?.state !== "ringing" && call.seats.get(call.ring.seat)?.person === undefined) {
            unanswered(call);
        } else {
            stir(call);
        }
        return OK;
    };

    // On the host: somebody at a contact answered, or joined a call going on.
    const joined = async (row: ContactRow, input: S2sCallInput<"live.join">): Promise<S2sCallAnswer> => {
        const call = calls.get(input.call);
        if (call === undefined || !call.host || !call.contacts.has(row.id)) {
            return GONE;
        }
        call.heard.set(row.id, deps.now());
        const kept = input.seat === undefined ? undefined : call.seats.get(input.seat);
        // The seat that rang, while nobody sits there: one given up on a moment ago is still theirs to take.
        const free = kept !== undefined && kept.contact === row.id && kept.state !== "in" && kept.since === undefined;
        if (!free && inCall(call).length + ringing(call).length >= LIVE_SEATS_MAX) {
            return refused(409, `at most ${LIVE_SEATS_MAX} are in one call`);
        }
        const seat = free ? kept : seatOf({ id: randomUUID(), state: "ringing", sandbox: row.document.name.slice(0, 120), contact: row.id });
        call.seats.set(seat.id, seat);
        seat.name = input.name;
        stand(seat, "in", deps.now());
        void handOn(call, input.signals.filter((signal) => signal.from === seat.id));
        settle(call);
        return { status: 200, body: { seat: seat.id, seats: [...call.seats.values()].map(wireSeat) } };
    };

    // Either side: signals for a seat, and on the host who left or turned it away.
    const said = async (row: ContactRow, input: S2sCallInput<"live.say">): Promise<S2sCallAnswer> => {
        const call = calls.get(input.call);
        if (call === undefined || !call.contacts.has(row.id)) {
            return GONE;
        }
        call.heard.set(row.id, deps.now());
        const theirs = (id: string | undefined): Seat | undefined => {
            const seat = id === undefined ? undefined : call.seats.get(id);
            return seat?.contact === row.id ? seat : undefined;
        };
        const gone = call.host ? theirs(input.left) : undefined;
        const away = call.host ? theirs(input.declined) : undefined;
        if (gone?.state === "in" || away?.state === "ringing") {
            if (gone?.state === "in") {
                stand(gone, "left", deps.now());
            }
            if (away?.state === "ringing") {
                stand(away, "declined", deps.now());
            }
            settle(call);
        }
        // A contact speaks for its own seats. The host speaks for everybody's but this sandbox's, and may pass on the first word
        // of a seat whose place in the list is still on its way; what it says is for the seats here, and goes no further.
        const speaks = ({ from, to }: LiveSignal): boolean =>
            call.host ? theirs(from) !== undefined : call.seats.get(from)?.person === undefined && call.seats.get(to)?.contact === undefined;
        const signals = (input.signals ?? []).filter(speaks);
        return (await handOn(call, signals)) ? OK : refused(404, "nobody sits there in this call");
    };

    /* WHAT A PERSON HERE ASKS */

    const shown = (call: Held, reader: string): LiveCall => {
        const seat = call.ring === undefined ? undefined : call.seats.get(call.ring.seat);
        return {
            id: call.id,
            contact: call.contact,
            host: call.host,
            video: call.video,
            by: call.by,
            startedAt: call.startedAt,
            seats: [...call.seats.values()].map((each) => shownSeat(each, reader)),
            ...opt("ring", call.ring === undefined || seat === undefined ? undefined : { seat: seat.id, signals: [...unreadAt(seat, 0).signals], until: call.ring.until }),
        };
    };

    const held = (id: string): Held => {
        const call = calls.get(id);
        if (call === undefined) {
            throw new LiveRefusal(404, "that call is over");
        }
        return call;
    };
    const seatHeld = (call: Held, id: string, who: LivePerson): Seat => {
        const seat = call.seats.get(id);
        if (seat === undefined || seat.person !== who.email) {
            throw new LiveRefusal(404, "no seat of yours in that call");
        }
        return seat;
    };

    const start: LiveCalls["start"] = async (who, input) => {
        const [first] = input.ring;
        const call = hold({ id: randomUUID(), host: true, contact: first?.contact ?? "", by: who.name, video: input.video, startedAt: deps.now() });
        const seat = seatOf({ id: randomUUID(), state: "ringing", sandbox: (await deps.name()).slice(0, 120), contact: undefined });
        call.seats.set(seat.id, seat);
        sit(call, seat, who);
        try {
            await ringEach(call, seat, who.name, input.ring);
        } catch (error) {
            call.beat?.dispose();
            clearTimeout(seat.idle);
            calls.delete(call.id);
            throw error;
        }
        deps.logger.info({ call: call.id, contacts: [...call.contacts], video: call.video }, "live: a call started");
        stir(call);
        return seated(call, seat);
    };

    const invite: LiveCalls["invite"] = async (who, id, input) => {
        const call = held(id);
        const seat = seatHeld(call, input.seat, who);
        if (!call.host) {
            throw new LiveRefusal(409, "only the sandbox a call was started at rings more people into it");
        }
        await ringEach(call, seat, who.name, input.ring);
        settle(call);
        return seated(call, seat);
    };

    const join: LiveCalls["join"] = async (who, id, input) => {
        const call = held(id);
        if (call.host) {
            if (inCall(call).length + ringing(call).length >= LIVE_SEATS_MAX) {
                throw new LiveRefusal(409, `at most ${LIVE_SEATS_MAX} are in one call`);
            }
            const seat = seatOf({ id: randomUUID(), state: "ringing", sandbox: (await deps.name()).slice(0, 120), contact: undefined });
            call.seats.set(seat.id, seat);
            sit(call, seat, who);
            settle(call);
            return seated(call, seat);
        }
        // Of two windows answering at once the first has the seat that rang; the other takes one of its own.
        const rang = call.ring !== undefined && call.ring.seat === input.seat ? call.seats.get(call.ring.seat) : undefined;
        if (rang !== undefined) {
            sit(call, rang, who);
            quiet(call, "answered");
            stir(call);
        }
        const answer = await tell(call.contact, "live.join", {
            call: call.id,
            name: who.name,
            signals: rang === undefined ? [] : input.signals.filter((signal) => signal.from === rang.id),
            ...opt("seat", rang?.id),
        });
        if (!answer.ok) {
            if (saysGone(answer)) {
                finish(call, "ended");
                throw new LiveRefusal(404, "that call is over");
            }
            if (rang !== undefined) {
                unsit(rang);
                stir(call);
                // It may have been heard all the same, and only its answer lost: nobody sits there now.
                void tell(call.contact, "live.say", { call: call.id, left: rang.id });
            }
            throw new LiveRefusal(502, answer.message);
        }
        const seat = answer.value.seat === rang?.id ? rang : seatOf({ id: answer.value.seat, state: "ringing", sandbox: (await deps.name()).slice(0, 120), contact: undefined });
        if (seat !== rang) {
            if (rang !== undefined) {
                unsit(rang);
            }
            call.seats.set(seat.id, seat);
            sit(call, seat, who);
        }
        takeSeats(call, answer.value.seats);
        // One who came after its line said "missed" is worth another, once it is over.
        call.told = false;
        stir(call);
        return seated(call, seat);
    };

    const decline: LiveCalls["decline"] = async (id) => {
        const call = held(id);
        const seat = call.ring === undefined ? undefined : call.seats.get(call.ring.seat);
        if (seat === undefined) {
            return;
        }
        call.declined = true;
        stand(seat, "declined", deps.now());
        unanswered(call);
        await tell(call.contact, "live.say", { call: call.id, declined: seat.id });
    };

    const say: LiveCalls["say"] = async (who, id, seatId, signals) => {
        const call = held(id);
        const seat = seatHeld(call, seatId, who);
        if (!(await handOn(call, signals.filter((signal) => signal.from === seat.id)))) {
            throw new LiveRefusal(502, "it did not reach the other side");
        }
    };

    async function* watch(who: LivePerson, id: string, seatId: string, after: number, signal: AbortSignal | undefined): AsyncGenerator<LiveFrame> {
        const call = past.get(id) ?? held(id);
        const seat = seatHeld(call, seatId, who);
        const reading = signal ?? new AbortController().signal;
        let wake: (() => void) | undefined;
        let moved = true;
        const told = (): void => {
            moved = true;
            wake?.();
        };
        clearTimeout(seat.idle);
        seat.readers.add(told);
        reading.addEventListener("abort", told);
        let cursor = after;
        let last = "";
        try {
            while (!reading.aborted) {
                moved = false;
                const { signals, read } = unreadAt(seat, cursor);
                if (signals.length > 0) {
                    cursor = read;
                    yield { kind: "signals", signals: [...signals], read };
                }
                const now = shown(call, who.email);
                const print = JSON.stringify(now);
                if (print !== last) {
                    last = print;
                    yield { kind: "call", call: now };
                }
                if (call.over !== undefined) {
                    yield { kind: "ended", ...opt("lost", call.over === "lost" ? true : undefined) };
                    return;
                }
                if (moved) {
                    continue;
                }
                const beaten = await new Promise<boolean>((resolve) => {
                    const timer = setTimeout(() => resolve(true), STREAM_BEAT_MS);
                    wake = () => {
                        clearTimeout(timer);
                        resolve(false);
                    };
                });
                wake = undefined;
                if (beaten) {
                    yield { kind: "beat" };
                }
            }
        } finally {
            reading.removeEventListener("abort", told);
            seat.readers.delete(told);
            if (seat.readers.size === 0 && seat.state === "in" && call.over === undefined) {
                awaitReader(call, seat);
            }
        }
    }

    return {
        list: (reader, shows) => [...calls.values()].filter((call) => openTo(call, reader, shows)).map((call) => shown(call, reader)),
        get: (id) => calls.get(id) ?? past.get(id),
        start,
        invite,
        join,
        decline,
        say,
        leave: async (who, id, seatId) => {
            const call = calls.get(id);
            const seat = call?.seats.get(seatId);
            if (call !== undefined && seat?.person === who.email) {
                await giveUp(call, seat);
            }
        },
        watch,
        handlers: {
            "live.ring": async (input, { row }) => rung(row, input),
            "live.seats": async (input, { row }) => seatsTold(row, input),
            "live.join": async (input, { row }) => joined(row, input),
            "live.say": async (input, { row }) => said(row, input),
        },
    };
};
