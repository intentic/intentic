import { Frames, refuse } from "@intentic/contract-serve";
import type { LiveCall, LiveFrame, LiveSeat, LiveSeated, LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import { browserCodecs } from "@intentic/web/call-link";
import { createOwnMedia } from "@intentic/web/call-media";
import { type CallSession, createCallSession, type SessionDeps } from "@intentic/web/call-session";
import { DEMO_USER } from "../../world/account";
import { demoState } from "../../states";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import type { Doors } from "../doors";
import { pushDomains } from "../machine/machineKit";
import { contactOf } from "../s2s/s2sContacts";
import { fileCall } from "../s2s/s2sThreads";
import { farMedia, talks, visitorMedia } from "./farPeople";

// VOICE AND VIDEO CALLS IN THE DEMO, both ends of them in this page: the editor's own, and for each contact a person whose
// browser is the same call engine (_editor/web models/calls/) with drawn pictures, connected to the visitor's over a real
// WebRTC connection that never leaves the page. This is the sandbox between them, as the daemon's s2s/live/ is: it seats
// people and hands on what connects them.
//
// A contact called answers a moment later, except where one says otherwise (`HOW`). With `?rings=` one calls the visitor:
//   voice   Ada's laptop, by voice
//   video   the research desk, with its camera on
//   group   the same, with somebody from support already there
//   screen  that, and one of them sharing the figures

type Api = SessionDeps[`api`];

interface Person {
    readonly name: string;
    readonly hue: number;
}
const PEOPLE: Readonly<Record<string, Person>> = {
    "ada-laptop": { name: `Ada Lin`, hue: 262 },
    research: { name: `Maja Nowak`, hue: 200 },
    "support-desk": { name: `Maya Ortiz`, hue: 150 },
    "release-box": { name: `Jonas Weber`, hue: 20 },
};
// The release box is nobody's desk: it rings out.
const HOW: Readonly<Record<string, `declines` | `rings out`>> = { "release-box": `rings out` };
const ANSWERS_AFTER_MS = 2_600;
const RINGS_OUT_AFTER_MS = 14_000;
const RING_MS = 45_000;
const CALLS_AFTER_MS = 1_500;

interface Sat {
    row: LiveSeat;
    readonly signals: LiveSignal[];
    readonly told: Set<() => void>;
    session?: CallSession;
}
interface Held {
    readonly id: string;
    readonly contact: string;
    readonly host: boolean;
    readonly video: boolean;
    readonly by: string;
    readonly startedAt: number;
    readonly seats: Sat[];
    /** Until when it rings at the visitor, and the seat it rings at. */
    ring?: { readonly seat: string; readonly until: number };
    answeredAt?: number;
    over: boolean;
}

const SHOP = new URL(DEMO_DAEMON_ORIGIN);
const calls = new Map<string, Held>();
const callOf = (id: string): Held => calls.get(id) ?? refuse(`That call is over.`, 404);
const seatIn = (call: Held, id: string): Sat => call.seats.find((seat) => seat.row.id === id) ?? refuse(`Nobody sits there.`, 404);

const shown = (call: Held, seat?: string): LiveCall => ({
    id: call.id,
    contact: call.contact,
    host: call.host,
    video: call.video,
    by: call.by,
    startedAt: call.startedAt,
    seats: call.seats.map((each) => ({ ...each.row })),
    ...(call.ring === undefined || (seat !== undefined && seat !== call.ring.seat)
        ? {}
        : { ring: { seat: call.ring.seat, signals: [...seatIn(call, call.ring.seat).signals], until: call.ring.until } }),
});
const tell = (call: Held): void => {
    call.seats.forEach((seat) => seat.told.forEach((told) => told()));
    pushDomains(`live-calls`);
};
const isHere = (seat: Sat): boolean => seat.row.contact === undefined;

const finish = (call: Held): void => {
    call.over = true;
    calls.delete(call.id);
    voices = calls.size === 0 ? 0 : voices;
    tell(call);
    const theirs = call.seats.find((seat) => seat.row.contact === call.contact);
    const people = call.seats.filter((seat) => seat.row.name !== undefined).length;
    fileCall(
        call.contact,
        call.host ? `out` : `in`,
        call.answeredAt !== undefined
            ? {
                  outcome: `answered`,
                  video: call.video,
                  seconds: Math.round((Date.now() - call.answeredAt) / 1_000),
                  ...(people > 2 ? { people } : {}),
              }
            : {
                  outcome: call.host && theirs?.row.state === `declined` ? `declined` : `missed`,
                  video: call.video,
                  ...(call.host ? {} : { by: call.by }),
              },
    );
};
const settle = (call: Held): void => {
    const here = call.seats.filter((seat) => seat.row.state === `in`).length;
    const waits = call.ring !== undefined || call.seats.some((seat) => seat.row.state === `ringing`);
    if (
        !call.over &&
        (here === 0 || (here === 1 && !waits) || (call.ring === undefined && !call.seats.some((seat) => isHere(seat) && seat.row.state === `in`)))
    ) {
        finish(call);
    } else {
        tell(call);
    }
};

const deliver = (call: Held, signals: readonly LiveSignal[]): void => {
    for (const signal of signals) {
        const seat = call.seats.find((each) => each.row.id === signal.to);
        seat?.signals.push(signal);
        seat?.told.forEach((told) => told());
    }
};
const seat = (call: Held, row: Omit<LiveSeat, `id`>): Sat => {
    const made: Sat = { row: { id: crypto.randomUUID(), ...row }, signals: [], told: new Set() };
    call.seats.push(made);
    return made;
};
const leave = (call: Held, id: string): void => {
    seatIn(call, id).row.state = `left`;
    settle(call);
};
const sit = (call: Held, id: string | undefined, name: string, signals: readonly LiveSignal[]): LiveSeated => {
    const kept = call.seats.find((each) => each.row.id === id && each.row.state === `ringing`);
    const mine = kept ?? seat(call, { state: `ringing`, sandbox: `acme-shop` });
    mine.row = { ...mine.row, state: `in`, name };
    delete call.ring;
    call.answeredAt ??= Date.now();
    deliver(call, signals);
    tell(call);
    return { seat: mine.row.id, call: shown(call, mine.row.id) };
};

// What a seat is streamed: everything said to it, then the call each time it moves.
const follow = (call: Held, id: string, after: number, emit: (frame: LiveFrame) => void, close: () => void): (() => void) => {
    const mine = seatIn(call, id);
    let read = after;
    const told = (): void => {
        if (mine.signals.length > read) {
            const signals = mine.signals.slice(read);
            read = mine.signals.length;
            emit({ kind: `signals`, signals, read });
        }
        emit({ kind: `call`, call: shown(call, id) });
        if (call.over) {
            emit({ kind: `ended` });
            close();
        }
    };
    mine.told.add(told);
    told();
    return () => mine.told.delete(told);
};

/* THE FAR END. */

const farApi = (call: Held, name: string): Api => {
    const nobody = async (): Promise<never> => refuse(`Not from this end.`, 403);
    return {
        list: async () => ({ calls: [] }),
        ice: async () => ({ iceServers: [], relay: false }),
        contacts: async () => [],
        start: nobody,
        invite: nobody,
        decline: async () => undefined,
        join: async (_id, { seat: at, signals = [] }) => sit(call, at, name, signals),
        signal: async (_id, { signals }) => deliver(call, signals),
        leave: async (_id, at) => leave(call, at),
        watch: async (_id, at, after, signal) => {
            const frames: LiveFrame[] = [];
            let wake = (): void => undefined;
            const state = { over: false };
            const done = (): void => {
                state.over = true;
                wake();
            };
            const stop = follow(
                call,
                at,
                after,
                (frame) => {
                    frames.push(frame);
                    wake();
                },
                done,
            );
            signal.addEventListener(`abort`, done, { once: true });
            return (async function* (): AsyncGenerator<LiveFrame> {
                while (!state.over || frames.length > 0) {
                    const next = frames.shift();
                    if (next !== undefined) {
                        yield next;
                    } else {
                        await new Promise<void>((resolve) => (wake = resolve));
                    }
                }
                stop();
            })();
        },
    };
};

const personOf = (contact: string): Person => PEOPLE[contact] ?? { name: contactOf(SHOP, contact).name, hue: 200 };
// The connections that are not the visitor's.
const farEnds = new WeakSet<RTCPeerConnection>();
const farPeer = (config: RTCConfiguration): RTCPeerConnection => {
    const made = new RTCPeerConnection(config);
    farEnds.add(made);
    return made;
};
const farSession = async (call: Held, contact: string): Promise<CallSession> => {
    const cell: { session?: CallSession } = {};
    const { name, hue } = personOf(contact);
    const media = createOwnMedia(() => cell.session?.refresh(), farMedia(contactOf(SHOP, contact).fingerprint, hue));
    const session = createCallSession({
        api: farApi(call, name),
        media,
        codecs: await browserCodecs(),
        config: () => ({ iceServers: [] }),
        over: () => undefined,
        makePeer: farPeer,
    });
    cell.session = session;
    await media.openVoice();
    return session;
};
const answer = async (call: Held, at: Sat, contact: string): Promise<void> => {
    const session = await farSession(call, contact);
    if (call.video) {
        await session.media.showCamera(true);
    }
    if (call.over || at.row.state !== `ringing`) {
        session.forget();
        return;
    }
    at.session = session;
    const rung: LiveCall = { ...shown(call), host: false, ring: { seat: at.row.id, signals: [...at.signals], until: Date.now() + RING_MS } };
    session.prepare(rung);
    await session.join(rung);
};
const rung = (call: Held, contact: string, offer: string | undefined, from: string): void => {
    const at = seat(call, { state: `ringing`, sandbox: contactOf(SHOP, contact).name, contact });
    if (offer !== undefined) {
        at.signals.push({ kind: `offer`, from, to: at.row.id, seq: 0, sdp: offer });
    }
    const how = HOW[contact];
    setTimeout(
        () => {
            if (how === undefined) {
                void answer(call, at, contact);
            } else if (at.row.state === `ringing`) {
                at.row.state = how === `declines` ? `declined` : `missed`;
                settle(call);
            }
        },
        how === `rings out` ? RINGS_OUT_AFTER_MS : ANSWERS_AFTER_MS,
    );
};

// Whose turn it is on each of the visitor's connections, in the order they were made: the ring round a face follows it.
let voices = 0;
const hearTurns = (): void => {
    if (!(`RTCPeerConnection` in globalThis)) {
        return;
    }
    const real = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = async function (this: RTCPeerConnection, ...given: unknown[]): Promise<void> {
        await Reflect.apply(real, this, given);
        if (!farEnds.has(this)) {
            const place = voices;
            voices += 1;
            talks(this, place, () => voices);
        }
    };
};

/* SOMEBODY CALLS THE VISITOR. */

const callsHere = async (kind: `voice` | `video` | `group` | `screen`): Promise<void> => {
    const contact = kind === `voice` ? `ada-laptop` : `research`;
    const call: Held = {
        id: crypto.randomUUID(),
        contact,
        host: false,
        video: kind !== `voice`,
        by: personOf(contact).name,
        startedAt: Date.now(),
        seats: [],
        over: false,
    };
    calls.set(call.id, call);
    const caller = seat(call, { state: `ringing`, sandbox: contactOf(SHOP, contact).name, contact });
    const mine = seat(call, { state: `ringing`, sandbox: `acme-shop` });
    call.ring = { seat: mine.row.id, until: Date.now() + RING_MS };
    const others = kind === `group` || kind === `screen` ? [`support-desk`, ...(kind === `group` ? [`release-box`] : [])] : [];
    for (const [from, at] of [
        [contact, caller],
        ...others.map((other): [string, Sat] => [other, seat(call, { state: `ringing`, sandbox: contactOf(SHOP, other).name, contact })]),
    ] as [string, Sat][]) {
        const session = await farSession(call, from);
        at.session = session;
        if (call.video) {
            // One of a group keeps their camera off, as somebody always does.
            await session.media.showCamera(from !== `release-box`);
        }
        if (kind === `screen` && from === `support-desk`) {
            await session.media.shareScreen(true);
        }
        await session.join({ ...shown(call), ring: { seat: at.row.id, signals: [], until: 0 } });
        call.ring = { seat: mine.row.id, until: Date.now() + RING_MS };
    }
    delete call.answeredAt;
    pushDomains(`live-calls`);
    setTimeout(() => {
        if (call.ring !== undefined) {
            delete call.ring;
            mine.row.state = `missed`;
            settle(call);
        }
    }, RING_MS);
};

if (typeof window !== `undefined`) {
    visitorMedia(DEMO_USER.email);
    hearTurns();
    const kind = demoState(`rings`);
    if (kind !== undefined) {
        setTimeout(() => void callsHere(kind), CALLS_AFTER_MS);
    }
}

export const liveCallsDoors = {
    list: () => ({ calls: [...calls.values()].filter((call) => !call.over).map((call) => shown(call)) }),
    ice: () => ({ iceServers: [], relay: false }),
    start: ({ ring, video }) => {
        const [first] = ring;
        const call: Held = {
            id: crypto.randomUUID(),
            contact: first?.contact ?? ``,
            host: true,
            video,
            by: DEMO_USER.name,
            startedAt: Date.now(),
            seats: [],
            over: false,
        };
        calls.set(call.id, call);
        const mine = seat(call, { state: `in`, sandbox: `acme-shop`, name: DEMO_USER.name, mine: true });
        ring.forEach(({ contact, sdp }) => rung(call, contact, sdp, mine.row.id));
        pushDomains(`live-calls`);
        return { seat: mine.row.id, call: shown(call, mine.row.id) };
    },
    invite: ({ id, ring, seat: from }) => {
        const call = callOf(id);
        ring.forEach(({ contact, sdp }) => rung(call, contact, sdp, from));
        tell(call);
        return { seat: from, call: shown(call, from) };
    },
    join: ({ id, seat: at, signals }) => sit(callOf(id), at, DEMO_USER.name, signals),
    decline: ({ id }) => {
        const call = callOf(id);
        for (const each of call.seats) {
            each.row.state = `left`;
        }
        delete call.ring;
        settle(call);
        return { ok: true as const };
    },
    signal: ({ id, signals }) => {
        deliver(callOf(id), signals);
        return { ok: true as const };
    },
    leave: ({ id, seat: at }) => {
        leave(callOf(id), at);
        return { ok: true as const };
    },
    watch: ({ id, seat: at, after }) =>
        new Frames<LiveFrame>((sink) =>
            follow(
                callOf(id),
                at,
                after,
                (frame) => sink.emit(frame),
                () => sink.close(),
            ),
        ),
} satisfies Doors<`liveCalls`>;
