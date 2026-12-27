import { sleep, startPeriodic, within } from "@intentic/base/async";
import type { LiveCall, LiveFrame, LiveSeat, LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import { computed, shallowRef, triggerRef } from "vue";
import { daemonErrorStatus } from "../../client/sandbox/sandboxRpc";
import { type CallLink, type Codecs, createCallLink, type LinkState, type MakePeer, type Shows, type SignalDraft } from "./callLink";
import type { CallsApi } from "./callsApi";
import type { OwnMedia } from "./ownMedia";
import { healthOf, type LinkFigures, type LinkHealth } from "./quality";
import { inOrder, outbox } from "./signalOrder";

/* ONE CALL, FROM THIS BROWSER'S SEAT IN IT. The sandbox says who is in it and carries what sets the connections up; the
 * connections themselves (callLink.ts), one to each other person, are this browser's.
 *
 * WHO OFFERS TO WHOM. Whoever rings sends their offer with the ring, so the answer is all that has to come back. Anybody who
 * comes in otherwise offers to everyone already there. Two who come in at the same moment may each take the other for the
 * one already there: of two offers that cross, the one from the lower seat stands.
 *
 * WHEN IT IS OVER. What the sandboxes say of a call and whether two people still hear each other are two things: a sandbox
 * that restarts, or loses its network, ends nothing for people connected to each other. Somebody is gone when their own
 * browser says so, or when the sandbox says so and there is no connection to say otherwise. */

/** Somebody in the call besides the reader, as a tile draws them. */
export interface CallPerson {
    readonly seat: LiveSeat;
    readonly link: CallLink | undefined;
    /** `blocked`: no way to them was found, and none may be; it is still being looked for. */
    readonly state: `ringing` | `blocked` | Exclude<LinkState, `closed`>;
    readonly shows: Shows;
    readonly health: LinkHealth;
    readonly figures: LinkFigures | undefined;
}

export interface SessionDeps {
    readonly api: CallsApi;
    readonly media: OwnMedia;
    readonly codecs: Codecs;
    /** Where the servers that find a way are, with their passes, as they stand now. */
    readonly config: () => RTCConfiguration;
    /** It is over, once: hung up here, there, or nobody left. */
    readonly over: (how: CallEnd) => void;
    readonly makePeer?: MakePeer;
}
/** `failed`: it never got anywhere, with what to say about it. */
export type CallEnd = { readonly kind: `hungUp` | `ended` } | { readonly kind: `failed`; readonly seats: readonly LiveSeat[] };

const REOPEN_MS = [200, 500, 1_000, 2_000, 4_000];
const FIGURES_MS = 3_000;
// A prepared answer is said in a few milliseconds. One that is not ready by now follows by itself.
const ANSWER_MS = 400;
// With nobody left to carry an offer for a new way, how long a lost one may still come back by itself.
const ALONE_MS = 15_000;
// A way is found in a second or two, or there is most likely none.
const BLOCKED_MS = 12_000;
const SILENT: Shows = { voice: true, camera: false, screen: false };

interface Tie {
    readonly link: CallLink;
    readonly offers: boolean;
    // Where they sit; none while the ring that names it is on its way, and what was said to them by then.
    seat: string | undefined;
    readonly waiting: SignalDraft[];
    readonly since: number;
    figures: LinkFigures | undefined;
}
// What two seats say to each other over the sandboxes, counted and put in order for as long as both sit there, whichever
// connection it is about: one given up for another goes on counting where it was.
interface Talk {
    said: number;
    readonly heard: ReturnType<typeof inOrder>;
}

const isOver = (error: unknown): boolean => {
    const status = daemonErrorStatus(error);
    return status === 404 || status === 403;
};

export const createCallSession = (deps: SessionDeps) => {
    const { api, media } = deps;
    const call = shallowRef<LiveCall>();
    const me = shallowRef<string>();
    /** The sandboxes know the call no more; whoever is connected goes on. */
    const detached = shallowRef(false);
    const connectedAt = shallowRef<number>();
    const ties = shallowRef(new Map<string, Tie>());
    const talks = new Map<string, Talk>();
    // Those whose own browser said they hung up.
    const gone = new Set<string>();
    const closing = new AbortController();
    let over = false;
    let alone: ReturnType<typeof setTimeout> | undefined;

    const id = (): string => call.value?.id ?? ``;
    const others = (): LiveSeat[] => call.value?.seats.filter((seat) => seat.id !== me.value) ?? [];
    const moved = (): void => triggerRef(ties);

    const out = outbox(async (signals) => {
        const seat = me.value;
        if (seat !== undefined) {
            await api.signal(id(), { seat, signals });
        }
    }, isOver);

    /* THE CONNECTIONS */

    const finish = (how: CallEnd): void => {
        if (over) {
            return;
        }
        over = true;
        clearTimeout(alone);
        closing.abort();
        out.stop();
        for (const talk of talks.values()) {
            talk.heard.stop();
        }
        for (const tie of ties.value.values()) {
            tie.link.close(true);
        }
        media.close();
        moved();
        deps.over(how);
    };
    const hangUp = (how: CallEnd = { kind: `hungUp` }): void => {
        const seat = me.value;
        if (!over && seat !== undefined && call.value !== undefined) {
            // the sandbox gives the seat up by itself if this does not arrive.
            void api.leave(id(), seat).catch(() => undefined);
        }
        finish(how);
    };

    const connected = (): boolean => [...ties.value.values()].some((tie) => tie.link.state() === `connected`);
    // Whether anybody is there or may still come, by everything known here.
    const settle = (): void => {
        if (over || call.value === undefined) {
            return;
        }
        if (connected()) {
            clearTimeout(alone);
            alone = undefined;
            connectedAt.value ??= Date.now();
        }
        const ended = detached.value;
        const left = others().filter((seat) => {
            const connects = ties.value.get(seat.id)?.link.state() === `connected`;
            return !gone.has(seat.id) && (connects || (!ended && (seat.state === `in` || seat.state === `ringing`)));
        });
        if (left.length > 0) {
            return;
        }
        const lost = [...ties.value.values()].some((tie) => tie.link.state() === `reconnecting`);
        if (ended && lost) {
            alone ??= setTimeout(() => finish({ kind: `ended` }), ALONE_MS);
            return;
        }
        const never = others().filter((seat) => seat.state === `declined` || seat.state === `missed` || seat.state === `unreachable`);
        if (connectedAt.value === undefined && call.value.host && never.length > 0) {
            finish({ kind: `failed`, seats: never });
            return;
        }
        hangUp({ kind: `ended` });
    };

    const drop = (seat: string, said: boolean): void => {
        const tie = ties.value.get(seat);
        if (tie !== undefined) {
            tie.link.close(said);
            ties.value.delete(seat);
            moved();
        }
    };
    const talkWith = (seat: string): Talk => {
        const held = talks.get(seat) ?? { said: 0, heard: inOrder((signal) => take(signal)) };
        talks.set(seat, held);
        return held;
    };
    const sayTo = (seat: string, draft: SignalDraft): number => {
        const talk = talkWith(seat);
        const seq = talk.said;
        talk.said += 1;
        out.say({ ...draft, from: me.value ?? ``, to: seat, seq });
        return seq;
    };
    const tieTo = (seat: string | undefined, offers: boolean): Tie => {
        const tie: Tie = {
            offers,
            seat,
            waiting: [],
            since: Date.now(),
            figures: undefined,
            link: createCallLink({
                offers,
                config: deps.config,
                codecs: deps.codecs,
                own: media.tracks,
                shows: media.shows,
                peers: () => Math.max(1, others().filter((each) => each.state === `in` && !gone.has(each.id)).length),
                // Before its seat has a name, after the offer the ring carries, which is the first.
                say: (draft) => (tie.seat === undefined ? tie.waiting.push(draft) : sayTo(tie.seat, draft)),
                changed: () => {
                    if (tie.seat !== undefined && tie.link.state() !== `connected` && others().find((each) => each.id === tie.seat)?.state === `left`) {
                        drop(tie.seat, false);
                    }
                    moved();
                    settle();
                },
                bye: () => {
                    if (tie.seat !== undefined) {
                        gone.add(tie.seat);
                        drop(tie.seat, false);
                    }
                    refresh();
                    settle();
                },
                ...(deps.makePeer === undefined ? {} : { makePeer: deps.makePeer }),
            }),
        };
        if (seat !== undefined) {
            ties.value.set(seat, tie);
            moved();
        }
        return tie;
    };
    // An offer that went with the ring gets the seat it rang at; what was said since follows it there.
    const seatTie = (tie: Tie, seat: string): void => {
        tie.seat = seat;
        ties.value.set(seat, tie);
        talkWith(seat).said = 1;
        for (const draft of tie.waiting.splice(0)) {
            sayTo(seat, draft);
        }
        moved();
    };
    const offerTo = async (seat: string): Promise<void> => {
        const tie = tieTo(undefined, true);
        ties.value.set(seat, tie);
        moved();
        const sdp = await tie.link.offer();
        if (ties.value.get(seat) === tie) {
            tie.seat = seat;
            tie.link.offered(sayTo(seat, { kind: `offer`, sdp }));
            for (const draft of tie.waiting.splice(0)) {
                sayTo(seat, draft);
            }
        }
    };
    const refresh = (): void => {
        for (const tie of ties.value.values()) {
            tie.link.refresh();
        }
    };

    const hear = (signal: LiveSignal): void => {
        if (signal.to === me.value && !gone.has(signal.from)) {
            talkWith(signal.from).heard.hear(signal);
        }
    };
    const take = (signal: LiveSignal): void => {
        let tie = ties.value.get(signal.from);
        if (tie?.offers === true && signal.kind === `offer`) {
            if (signal.from > signal.to) {
                // Theirs crossed this one's own, which stands.
                return;
            }
            drop(signal.from, false);
            tie = undefined;
        }
        tie ??= tieTo(signal.from, false);
        tie.link.hear(signal);
        if (!ringing) {
            void tie.link.release();
        }
    };

    /* THE SANDBOX'S WORD */

    // When each was first seen to sit here: a way to them is looked for from then, not from when it began to ring.
    const satAt = new Map<string, number>();
    let inBefore = 0;
    const stands = (now: LiveCall): void => {
        call.value = now;
        for (const [seat, tie] of ties.value) {
            const state = others().find((each) => each.id === seat)?.state;
            if (state === `declined` || state === `missed` || state === `unreachable` || (state === `left` && tie.link.state() !== `connected`)) {
                drop(seat, false);
            }
        }
        for (const seat of others()) {
            if (seat.state === `in` && !satAt.has(seat.id)) {
                satAt.set(seat.id, Date.now());
            }
        }
        const inNow = others().filter((seat) => seat.state === `in`).length;
        if (inNow !== inBefore) {
            // Each is sent less the more there are.
            inBefore = inNow;
            refresh();
        }
        settle();
    };
    const read = (frame: LiveFrame): void => {
        if (frame.kind === `call`) {
            stands(frame.call);
        } else if (frame.kind === `signals`) {
            frame.signals.forEach(hear);
        } else if (frame.kind === `ended`) {
            detached.value = true;
            settle();
        }
    };
    const follow = async (): Promise<void> => {
        let after = 0;
        let failures = 0;
        // allow(product-polling): the stream opened again after it broke, further apart each time, until the call is over.
        while (!closing.signal.aborted && !detached.value) {
            try {
                for await (const frame of await api.watch(id(), me.value ?? ``, after, closing.signal)) {
                    failures = 0;
                    if (frame.kind === `signals`) {
                        after = frame.read;
                    }
                    read(frame);
                }
            } catch (error) {
                if (isOver(error)) {
                    detached.value = true;
                    settle();
                }
            }
            if (!closing.signal.aborted && !detached.value) {
                await sleep(REOPEN_MS[Math.min(failures, REOPEN_MS.length - 1)] ?? 0, { signal: closing.signal });
                failures += 1;
            }
        }
    };

    // Seated: its words may go, and the sandbox is listened to.
    let ringing = false;
    const sit = (seat: string, now: LiveCall): void => {
        me.value = seat;
        ringing = false;
        stands(now);
        out.open();
        void follow();
    };

    // allow(product-polling): a connection's own counters, which say nothing as they move; for as long as the call lasts.
    startPeriodic({
        everyMs: FIGURES_MS,
        signal: closing.signal,
        run: async () => {
            await Promise.all(
                [...ties.value.values()].map(async (tie) => {
                    // one taken down as it was read has none.
                    tie.figures = await tie.link.figures().catch(() => undefined);
                }),
            );
            moved();
        },
    });

    /* RINGING OUT */

    // Rings contacts, each with an offer of its own on the way with the ring.
    const ringWith = async (contacts: readonly string[], ask: (ring: { contact: string; sdp: string }[]) => Promise<{ seat: string; call: LiveCall }>) => {
        const made = await Promise.all(
            contacts.map(async (contact) => {
                const tie = tieTo(undefined, true);
                return { contact, tie, sdp: await tie.link.offer() };
            }),
        );
        try {
            const seated = await ask(made.map(({ contact, sdp }) => ({ contact, sdp })));
            if (over) {
                void api.leave(seated.call.id, seated.seat).catch(() => undefined);
            }
            me.value = seated.seat;
            for (const { contact, tie } of made) {
                const seat = seated.call.seats.findLast((each) => each.contact === contact && !ties.value.has(each.id));
                if (seat === undefined || over) {
                    tie.link.close(false);
                } else {
                    seatTie(tie, seat.id);
                }
            }
            return seated;
        } catch (error) {
            for (const { tie } of made) {
                tie.link.close(false);
            }
            throw error;
        }
    };

    const standing = (seat: LiveSeat, tie: Tie | undefined): CallPerson[`state`] => {
        const link = tie?.link.state();
        if (seat.state === `ringing` && link !== `connected`) {
            return `ringing`;
        }
        if (link === `connected` || link === `reconnecting`) {
            return link;
        }
        return tie !== undefined && Date.now() - Math.max(tie.since, satAt.get(seat.id) ?? 0) > BLOCKED_MS ? `blocked` : `connecting`;
    };
    const people = computed((): readonly CallPerson[] =>
        [...others()]
            .filter((seat) => seat.state === `in` || seat.state === `ringing` || ties.value.get(seat.id)?.link.state() === `connected`)
            .filter((seat) => !gone.has(seat.id))
            .map((seat) => {
                const tie = ties.value.get(seat.id);
                const figures = tie?.figures;
                return {
                    seat,
                    link: tie?.link,
                    state: standing(seat, tie),
                    shows: tie?.link.shown() ?? SILENT,
                    health: figures === undefined ? `good` : healthOf(figures),
                    figures,
                };
            }),
    );

    return {
        call,
        people,
        detached,
        /** When the first of them could be heard: what the clock counts from. */
        connectedAt,
        media,
        start: async (contacts: readonly string[], video: boolean): Promise<void> => {
            const seated = await ringWith(contacts, (ring) => api.start({ ring, video }));
            if (!over) {
                sit(seated.seat, seated.call);
            }
        },
        invite: async (contact: string): Promise<void> => {
            const seat = me.value;
            if (seat !== undefined) {
                stands((await ringWith([contact], (ring) => api.invite(id(), { ring, seat }))).call);
            }
        },
        /** Reads the offer that rang and has the answer ready, telling nobody. */
        prepare: (rung: LiveCall): void => {
            if (rung.ring !== undefined) {
                ringing = true;
                call.value = rung;
                me.value = rung.ring.seat;
                rung.ring.signals.forEach(hear);
            }
        },
        /** Answers what rang, or comes into a call going on. */
        join: async (now: LiveCall): Promise<void> => {
            const rang = now.ring?.seat;
            call.value = now;
            // The answer goes with the word that it was answered, which is what the caller is waiting for.
            await within(Promise.all([...ties.value.values()].map((tie) => tie.link.release())), ANSWER_MS, undefined);
            const seated = await api.join(now.id, { ...(rang === undefined ? {} : { seat: rang }), signals: rang === undefined ? [] : out.take() });
            if (over) {
                void api.leave(now.id, seated.seat).catch(() => undefined);
                return;
            }
            if (seated.seat !== rang) {
                // Somebody else here was quicker, or it had stopped ringing: a seat of its own, and offers of its own.
                [...ties.value.keys()].forEach((seat) => drop(seat, false));
            }
            sit(seated.seat, seated.call);
            const awaited = seated.call.seats.filter((seat) => seat.state === `in` && seat.id !== seated.seat && !ties.value.has(seat.id));
            await Promise.all(awaited.map((seat) => offerTo(seat.id)));
        },
        hangUp: () => hangUp(),
        /** Puts away what was made ready, telling nobody: it was answered elsewhere, or turned away. */
        forget: () => finish({ kind: `ended` }),
        refresh,
        /** The network changed under it: every connection looks for a new way at once. */
        heal: () => ties.value.forEach((tie) => tie.link.heal()),
        connectedNow: connected,
    };
};
export type CallSession = ReturnType<typeof createCallSession>;
