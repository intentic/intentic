import type { LiveCall, LiveFrame, LiveSeat, LiveSeated, LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import type { MakePeer } from "./callLink";
import type { CallsApi } from "./callsApi";

// CALLS WITHOUT A BROWSER OR A SANDBOX, for suites: connections that hold to WebRTC's own rules on what may be set when and
// come up once both ends have each other's description and an address, and a sandbox that seats people and carries what they
// say. Real ones of both are what the browser run and the daemon's own integration suite are for.

type Listener = (event: never) => void;
class Emitter {
    private readonly listeners = new Map<string, Set<Listener>>();
    addEventListener(type: string, listener: Listener): void {
        this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
    }
    removeEventListener(type: string, listener: Listener): void {
        this.listeners.get(type)?.delete(listener);
    }
    emit(type: string, event: object = {}): void {
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event as never);
        }
    }
}

export class FakeTrack extends Emitter {
    enabled = true;
    contentHint = ``;
    readyState = `live`;
    constructor(
        readonly kind: `audio` | `video`,
        readonly label: string = kind,
    ) {
        super();
    }
    getSettings = () => ({ width: 1_280, height: 720 });
    held: MediaTrackConstraints = {};
    getConstraints = () => this.held;
    applyConstraints = async (constraints: MediaTrackConstraints) => {
        this.held = constraints;
    };
    stop(): void {
        this.readyState = `ended`;
    }
}
export class FakeStream {
    private readonly tracks: FakeTrack[];
    constructor(tracks: FakeTrack[] = []) {
        this.tracks = [...tracks];
    }
    addTrack = (track: FakeTrack): void => void this.tracks.push(track);
    getAudioTracks = () => this.tracks.filter((track) => track.kind === `audio`);
    getVideoTracks = () => this.tracks.filter((track) => track.kind === `video`);
    getTracks = () => this.tracks;
}

class FakeSender {
    track: FakeTrack | null = null;
    parameters: { encodings: Record<string, unknown>[] } = { encodings: [] };
    replaceTrack = async (track: FakeTrack | null): Promise<void> => {
        this.track = track;
    };
    getParameters = () => structuredClone(this.parameters);
    setParameters = async (parameters: { encodings: Record<string, unknown>[] }): Promise<void> => {
        this.parameters = parameters;
    };
}
class FakePlace {
    direction = `sendrecv`;
    readonly sender = new FakeSender();
    readonly receiver: { track: FakeTrack };
    constructor(readonly kind: `audio` | `video`) {
        this.receiver = { track: new FakeTrack(kind, `theirs`) };
    }
    setCodecPreferences = (): void => undefined;
}
class FakeWords extends Emitter {
    readyState = `connecting`;
    other: FakeWords | undefined;
    send = (data: string): void => {
        const { other } = this;
        queueMicrotask(() => other?.emit(`message`, { data }));
    };
}

/** Every connection made, by the description it gave of itself; what a suite breaks a way with. */
export class FakePeer extends Emitter {
    static readonly made: FakePeer[] = [];
    signalingState = `stable`;
    connectionState = `new`;
    localDescription: { type: string; sdp: string } | null = null;
    remote: { type: string; sdp: string } | null = null;
    readonly places: FakePlace[] = [];
    readonly words = new FakeWords();
    readonly name = `peer${FakePeer.made.length}`;
    generation = 0;
    addressed = false;
    /** No way between this and any other is found. */
    static walled = false;

    constructor(readonly config: RTCConfiguration) {
        super();
        FakePeer.made.push(this);
    }
    createDataChannel = () => this.words;
    addTransceiver = (kind: `audio` | `video`): FakePlace => {
        const place = new FakePlace(kind);
        this.places.push(place);
        return place;
    };
    getTransceivers = () => this.places;
    setConfiguration = (): void => undefined;
    createOffer = async (options?: { iceRestart?: boolean }) => {
        this.generation += options?.iceRestart === true ? 1 : 0;
        return { type: `offer`, sdp: `${this.name}#${this.generation}` };
    };
    createAnswer = async () => {
        if (this.signalingState !== `have-remote-offer`) {
            throw new Error(`no offer to answer`);
        }
        return { type: `answer`, sdp: `${this.name}#${this.generation}` };
    };
    setLocalDescription = async (description: { type: string; sdp: string }): Promise<void> => {
        const allowed = description.type === `offer` ? [`stable`, `have-local-offer`] : [`have-remote-offer`];
        if (!allowed.includes(this.signalingState)) {
            throw new Error(`cannot set a local ${description.type} in ${this.signalingState}`);
        }
        this.localDescription = description;
        this.signalingState = description.type === `offer` ? `have-local-offer` : `stable`;
        queueMicrotask(() => {
            for (const line of [0, 1]) {
                this.emit(`icecandidate`, { candidate: { candidate: `${description.sdp} address ${line}`, sdpMid: `0`, sdpMLineIndex: 0 } });
            }
        });
        this.connect();
    };
    setRemoteDescription = async (description: { type: string; sdp: string }): Promise<void> => {
        const allowed = description.type === `offer` ? [`stable`] : [`have-local-offer`];
        if (!allowed.includes(this.signalingState)) {
            throw new Error(`cannot set a remote ${description.type} in ${this.signalingState}`);
        }
        this.remote = description;
        this.addressed = false;
        this.signalingState = description.type === `offer` ? `have-remote-offer` : `stable`;
        if (description.type === `offer` && this.places.length === 0) {
            for (const kind of [`audio`, `video`, `video`, `audio`] as const) {
                this.addTransceiver(kind);
            }
        }
    };
    addIceCandidate = async ({ candidate }: { candidate: string }): Promise<void> => {
        if (this.remote === null || !candidate.startsWith(`${this.remote.sdp} `)) {
            throw new Error(`an address of another description`);
        }
        this.addressed = true;
        this.connect();
    };
    private get other(): FakePeer | undefined {
        return FakePeer.made.find((peer) => peer.localDescription?.sdp === this.remote?.sdp && peer.remote?.sdp === this.localDescription?.sdp);
    }
    private connect(): void {
        const { other } = this;
        if (FakePeer.walled || other === undefined || !this.addressed || !other.addressed || this.signalingState !== `stable` || other.signalingState !== `stable`) {
            return;
        }
        for (const [end, far] of [
            [this, other],
            [other, this],
        ] as const) {
            end.words.other = far.words;
            end.become(`connected`);
            if (end.words.readyState !== `open`) {
                end.words.readyState = `open`;
                queueMicrotask(() => end.words.emit(`open`));
            }
        }
    }
    become(state: string): void {
        if (this.connectionState !== state && this.connectionState !== `closed`) {
            this.connectionState = state;
            this.emit(`connectionstatechange`);
        }
    }
    getStats = async () => new Map();
    close(): void {
        const { other } = this;
        this.connectionState = `closed`;
        this.words.readyState = `closed`;
        // The far end hears nothing more, which it takes a moment to notice.
        setTimeout(() => other?.become(`disconnected`), 1_000);
    }
}
// SAFETY: the fake answers every part of a connection callLink.ts uses, under the names it uses them by.
export const fakePeers: MakePeer = (config) => new FakePeer(config) as unknown as RTCPeerConnection;

/* A SANDBOX that seats whoever asks, as the daemon's own does (s2s/live/live-calls.ts), for everybody at once. */

interface Box {
    signals: LiveSignal[];
    readonly told: Set<() => void>;
}
export const fakeSandbox = (scramble = false) => {
    let made = 0;
    const seats: LiveSeat[] = [];
    const boxes = new Map<string, Box>();
    const offers = new Map<string, LiveSignal[]>();
    const joined: string[][] = [];
    const state = { ended: false, down: false, forgot: false, requests: 0 };
    const boxOf = (seat: string): Box => {
        const box = boxes.get(seat) ?? { signals: [], told: new Set() };
        boxes.set(seat, box);
        return box;
    };
    const tellAll = (): void => boxes.forEach((box) => box.told.forEach((told) => told()));
    const callFor = (me: string | undefined, contact = `c`): LiveCall => ({
        id: `call`,
        contact,
        host: me === `s1`,
        video: false,
        by: `ada`,
        startedAt: 0,
        seats: seats.map((seat) => ({ ...seat })),
        ...(me !== undefined && offers.has(me) ? { ring: { seat: me, signals: offers.get(me) ?? [], until: 0 } } : {}),
    });
    const seat = (name: string | undefined, contact?: string): LiveSeat => {
        made += 1;
        const row: LiveSeat = { id: `s${made}`, state: name === undefined ? `ringing` : `in`, sandbox: contact ?? `ada`, ...(name === undefined ? {} : { name }), ...(contact === undefined ? {} : { contact }) };
        seats.push(row);
        return row;
    };
    const rowOf = (id: string): LiveSeat => {
        const row = seats.find((each) => each.id === id);
        if (row === undefined) {
            throw Object.assign(new Error(`no such seat`), { status: 404 });
        }
        return row;
    };
    const deliver = (signals: readonly LiveSignal[]): void => {
        for (const signal of signals) {
            boxOf(signal.to).signals.push(signal);
            if (scramble) {
                // Twice, and ahead of whatever came just before it.
                boxOf(signal.to).signals.splice(-2, 0, signal);
            }
        }
        tellAll();
    };
    const settle = (): void => {
        const inNow = seats.filter((each) => each.state === `in`).length;
        state.ended = state.ended || inNow === 0 || (inNow === 1 && !seats.some((each) => each.state === `ringing`));
        tellAll();
    };
    const ring = (from: string, asked: readonly { contact: string; sdp?: string | undefined }[]): void => {
        for (const { contact, sdp } of asked) {
            const row = seat(undefined, contact);
            offers.set(row.id, sdp === undefined ? [] : [{ kind: `offer`, from, to: row.id, seq: 0, sdp }]);
            boxOf(row.id).signals.push(...(offers.get(row.id) ?? []));
        }
    };
    const api = (person: string): CallsApi => ({
        list: async () => ({ calls: [] }),
        ice: async () => ({ iceServers: [], relay: false }),
        contacts: async () => [],
        start: async ({ ring: asked }): Promise<LiveSeated> => {
            const mine = seat(person);
            ring(mine.id, asked);
            return { seat: mine.id, call: callFor(mine.id) };
        },
        invite: async (_id, { ring: asked, seat: mine }) => {
            ring(mine, asked);
            tellAll();
            return { seat: mine, call: callFor(mine) };
        },
        join: async (_id, { seat: rang, signals = [] }) => {
            joined.push(signals.map((signal) => signal.kind));
            const free = rang === undefined ? undefined : seats.find((each) => each.id === rang && each.state === `ringing`);
            const mine = free ?? seat(person);
            Object.assign(mine, { state: `in`, name: person });
            offers.delete(mine.id);
            deliver(signals.filter((signal) => signal.from === mine.id));
            tellAll();
            return { seat: mine.id, call: callFor(mine.id) };
        },
        decline: async () => undefined,
        signal: async (_id, { signals }) => {
            state.requests += 1;
            if (state.down) {
                throw Object.assign(new Error(`down`), { status: 502 });
            }
            deliver(signals);
        },
        leave: async (_id, mine) => {
            rowOf(mine).state = `left`;
            settle();
        },
        watch: async (_id, mine, after, signal) => {
            const box = boxOf(mine);
            return (async function* (): AsyncGenerator<LiveFrame> {
                let read = after;
                let moved = true;
                let wake = (): void => undefined;
                const told = (): void => {
                    moved = true;
                    wake();
                };
                box.told.add(told);
                signal.addEventListener(`abort`, told, { once: true });
                while (!signal.aborted) {
                    moved = false;
                    if (state.forgot) {
                        throw Object.assign(new Error(`that call is over`), { status: 404 });
                    }
                    if (box.signals.length > read) {
                        const signals = box.signals.slice(read);
                        read = box.signals.length;
                        yield { kind: `signals`, signals, read };
                    }
                    yield { kind: `call`, call: callFor(mine) };
                    if (state.ended) {
                        yield { kind: `ended` };
                        return;
                    }
                    if (!moved) {
                        await new Promise<void>((resolve) => (wake = resolve));
                    }
                }
            })();
        },
    });
    return {
        api,
        state,
        seats,
        /** What came with each word that somebody came in. */
        joined,
        /** What rings at a contact, as its window reads it. */
        rung: (contact: string): LiveCall => {
            const row = seats.findLast((each) => each.contact === contact && each.state === `ringing`);
            return callFor(row?.id, `ada`);
        },
        /** The call as somebody who came late reads it. */
        going: (): LiveCall => callFor(undefined, `ada`),
        turnAway: (contact: string, how: `declined` | `missed` = `declined`): void => {
            for (const row of seats) {
                if (row.contact === contact && row.state === `ringing`) {
                    row.state = how;
                }
            }
            settle();
        },
        end: (): void => {
            state.ended = true;
            tellAll();
        },
        forget: (): void => {
            state.forgot = true;
            tellAll();
        },
    };
};
