import { within } from "@intentic/base/async";
import type { LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { beginningAt, cameraPlan, type LinkFigures, orderCodecs, orderVoice, type PicturePlan, screenFps, screenPlan, screenShape, VOICE_KBPS, startKbps } from "./quality";

/* ONE PERSON IN A CALL, AS THIS BROWSER REACHES THEM: a connection straight to theirs. What it needs to be set up goes over
 * the two sandboxes (`say`, `hear`); once it is up, everything between the two goes over it alone.
 *
 * SET UP ONCE. The offer asks for everything a call may ever carry (a voice, a camera, a screen and its sound) and a small
 * channel for words between the two browsers, so a camera switched on or a screen shared mid-call puts a track where a
 * place is waiting for it, with nothing negotiated and nothing to wait for. One side makes every offer, for good, so the
 * two never offer across each other.
 *
 * AN ANSWER MADE READY. The offer comes in with the ring. A window reads it and has its answer ready while it rings, and
 * keeps it until `release`: until somebody answers, nothing is said back, no address of this computer is looked up, and
 * none of the caller's is tried. */

/** The tracks this browser sends to everybody: null where there is none now. */
export interface OwnTracks {
    readonly voice: MediaStreamTrack | null;
    readonly camera: MediaStreamTrack | null;
    readonly screen: MediaStreamTrack | null;
    readonly screenSound: MediaStreamTrack | null;
}
/** What of a person's can be heard and seen now, in their own browser's words. */
export interface Shows {
    readonly voice: boolean;
    readonly camera: boolean;
    readonly screen: boolean;
}
/** How many lines tall each of a person's pictures is drawn here, in the screen's own pixels: 0 where it is not. */
export interface Wants {
    readonly camera: number;
    readonly screen: number;
}

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;
/** A signal without whose it is, whom it is for and its place: the session's to add (callSession.ts). */
export type SignalDraft = Without<LiveSignal, `from` | `to` | `seq`>;

// What the two browsers tell each other, over their own channel. Read as any other person's words are: checked.
const LINES_MAX = 4_320;
const WordSchema = z.discriminatedUnion(`t`, [
    z.object({ t: z.literal(`shows`), voice: z.boolean(), camera: z.boolean(), screen: z.boolean() }),
    z.object({ t: z.literal(`wants`), camera: z.number().min(0).max(LINES_MAX), screen: z.number().min(0).max(LINES_MAX) }),
    z.object({ t: z.literal(`bye`) }),
]);
type Word = z.infer<typeof WordSchema>;
const WORD_MAX = 1_024;

export type LinkState = `connecting` | `connected` | `reconnecting` | `closed`;

/** The browser's own connection; a test hands its fake. */
export type MakePeer = (config: RTCConfiguration) => RTCPeerConnection;
export const browserPeer: MakePeer = (config) => new RTCPeerConnection(config);
/** Codecs this browser can be sent, and which of them its hardware decodes. */
export interface Codecs {
    readonly voice: readonly RTCRtpCodec[];
    readonly picture: readonly RTCRtpCodec[];
    readonly helped: ReadonlySet<string>;
}

export interface LinkDeps {
    /** This side makes the offers. */
    readonly offers: boolean;
    readonly config: () => RTCConfiguration;
    readonly codecs: Codecs;
    readonly own: () => OwnTracks;
    readonly shows: () => Shows;
    /** How many others this browser sends to, this one among them. */
    readonly peers: () => number;
    /** Sends it on its way to them, and answers its place among what this side said. */
    readonly say: (signal: SignalDraft) => number;
    /** Something a tile draws moved. */
    readonly changed: () => void;
    /** They hung up, in their own browser's words. */
    readonly bye: () => void;
    readonly makePeer?: MakePeer;
}

export interface CallLink {
    /** Makes the offer and answers its words, for the ring that carries them; what follows it is said as it is found. */
    readonly offer: () => Promise<string>;
    /** The offer's place among what was said to them, where it was not the first. */
    readonly offered: (seq: number) => void;
    readonly hear: (signal: LiveSignal) => void;
    /** Lets a prepared answer go; done once it is said, and with it a first address of this computer where one is found at once. */
    readonly release: () => Promise<void>;
    /** Another way is looked for at once: the network changed, or the one there was is gone. */
    readonly heal: () => void;
    /** The tracks, what they show or how many there are to send to changed. */
    readonly refresh: () => void;
    readonly want: (wants: Wants) => void;
    readonly state: () => LinkState;
    readonly shown: () => Shows;
    /** Their voice, and their camera with it, so the two are kept together. */
    readonly person: MediaStream;
    readonly screen: MediaStream;
    /** How loud their voice is this moment, 0 to 1. */
    readonly loudness: () => number;
    readonly figures: () => Promise<LinkFigures | undefined>;
    /** `said`: they are told, so their side ends it at once rather than waiting for a way that will not come back. */
    readonly close: (said: boolean) => void;
}

// How long a way that went quiet is given to come back by itself, and how often another is asked for while none is found.
const QUIET_MS = 2_500;
const HEAL_EVERY_MS = 8_000;
// This computer's own address is found in a few milliseconds, and spares whoever waits for it a crossing; a relay's is not worth the wait.
const FIRST_ADDRESS_MS = 25;
// Until a browser says how large it draws a camera: enough for most tiles, so the first picture is not a blur.
const FIRST_WANTS: Wants = { camera: 540, screen: 1 };

interface Places {
    readonly voice: RTCRtpTransceiver;
    readonly camera: RTCRtpTransceiver;
    readonly screen: RTCRtpTransceiver;
    readonly screenSound: RTCRtpTransceiver;
}

const prefer = (place: RTCRtpTransceiver, codecs: RTCRtpCodec[]): void => {
    // Asked for in an order; a browser that takes no order, or not this one, sends what it would have anyway.
    try {
        if (codecs.length > 0) {
            place.setCodecPreferences(codecs);
        }
    } catch {
        // its own order stands.
    }
};

const linesOf = (track: MediaStreamTrack): number => {
    const { width = 1_280, height = 720 } = track.getSettings();
    // A phone held upright: its short side is what its lines are.
    return Math.min(width, height);
};

export const createCallLink = (deps: LinkDeps): CallLink => {
    const peer = (deps.makePeer ?? browserPeer)(deps.config());
    const words = peer.createDataChannel(`words`, { negotiated: true, id: 0 });
    const person = new MediaStream();
    const screen = new MediaStream();
    // Named to the other side as one stream each, which is how its browser knows to keep a voice and a face together.
    const own = { person: new MediaStream(), screen: new MediaStream() };

    let places: Places | undefined;
    let shown: Shows = { voice: true, camera: false, screen: false };
    let wanted = FIRST_WANTS;
    let wants: Wants | undefined;
    let everUp = false;
    let closed = false;
    let healing: ReturnType<typeof setTimeout> | undefined;
    // The last offer made, by its place among what was said, and when; `answered` once it has been. The first goes with the
    // ring, or is the first thing said, so it is 0 either way.
    let offered: { seq: number; at: number; answered: boolean } | undefined;

    // Whatever is done to the connection is done one after the other: each step stands on the last.
    let turn: Promise<void> = Promise.resolve();
    const next = (step: () => Promise<void>): Promise<void> => {
        turn = turn.then(async () => {
            if (closed) {
                return;
            }
            try {
                await step();
            } catch {
                // a candidate of a way since given up, a description that crossed another: the healing makes up for it.
            }
        });
        return turn;
    };
    const released = Promise.withResolvers<void>();
    if (deps.offers) {
        released.resolve();
    }
    const answered = Promise.withResolvers<void>();
    const addressed = Promise.withResolvers<void>();

    const tell = (word: Word): void => {
        if (words.readyState === `open`) {
            words.send(JSON.stringify(word));
        }
    };

    /* WHAT IS SENT */

    const tune = async (sender: RTCRtpSender, change: (encoding: RTCRtpEncodingParameters, parameters: RTCRtpSendParameters) => void): Promise<void> => {
        const parameters = sender.getParameters();
        if (parameters.encodings.length === 0) {
            parameters.encodings.push({});
        }
        for (const encoding of parameters.encodings) {
            change(encoding, parameters);
        }
        // a browser that takes none of it sends at its own size and rate.
        await sender.setParameters(parameters).catch(() => undefined);
    };
    const asPlanned = (plan: PicturePlan, track: MediaStreamTrack, keeps: RTCDegradationPreference) => (encoding: RTCRtpEncodingParameters, parameters: RTCRtpSendParameters): void => {
        encoding.active = plan.active;
        if (plan.active) {
            encoding.maxBitrate = plan.kbps * 1_000;
            encoding.maxFramerate = plan.fps;
            encoding.scaleResolutionDownBy = Math.max(1, linesOf(track) / plan.height);
        }
        parameters.degradationPreference = keeps;
    };
    const put = async (sender: RTCRtpSender, track: MediaStreamTrack | null): Promise<void> => {
        if (sender.track !== track) {
            await sender.replaceTrack(track);
        }
    };
    const showScreen = async (sender: RTCRtpSender, track: MediaStreamTrack): Promise<void> => {
        const fps = screenFps(deps.peers());
        const paced = track.getConstraints().frameRate;
        if (typeof paced !== `object` || paced.max !== fps) {
            // one that takes no pace goes out at its own.
            await track.applyConstraints(screenShape(fps)).catch(() => undefined);
        }
        await tune(sender, asPlanned(screenPlan(wanted.screen, deps.peers(), linesOf(track)), track, `maintain-resolution`));
    };
    const send = async (): Promise<void> => {
        if (places === undefined) {
            return;
        }
        const { voice, camera, screen: shared, screenSound } = deps.own();
        await Promise.all([put(places.voice.sender, voice), put(places.camera.sender, camera), put(places.screen.sender, shared), put(places.screenSound.sender, screenSound)]);
        await Promise.all([
            tune(places.voice.sender, (encoding) => {
                encoding.maxBitrate = VOICE_KBPS * 1_000;
                encoding.priority = `high`;
                encoding.networkPriority = `high`;
            }),
            camera === null ? undefined : tune(places.camera.sender, asPlanned(cameraPlan(wanted.camera, deps.peers()), camera, `maintain-framerate`)),
            shared === null ? undefined : showScreen(places.screen.sender, shared),
        ]);
    };

    /* THE PLACES a call has, on both sides in one order. */

    const arrange = (made: Places): void => {
        places = made;
        for (const place of [made.voice, made.camera, made.screen, made.screenSound]) {
            place.direction = `sendrecv`;
        }
        // absent in older browsers, whose voice and face then keep together by luck.
        made.voice.sender.setStreams?.(own.person);
        made.camera.sender.setStreams?.(own.person);
        made.screen.sender.setStreams?.(own.screen);
        made.screenSound.sender.setStreams?.(own.screen);
        prefer(made.voice, orderVoice(deps.codecs.voice, deps.peers() <= 3));
        prefer(made.camera, orderCodecs(deps.codecs.picture, `camera`, deps.codecs.helped));
        prefer(made.screen, orderCodecs(deps.codecs.picture, `screen`, deps.codecs.helped));
        person.addTrack(made.voice.receiver.track);
        person.addTrack(made.camera.receiver.track);
        screen.addTrack(made.screen.receiver.track);
        screen.addTrack(made.screenSound.receiver.track);
    };
    const makePlaces = (): void => {
        const place = (kind: `audio` | `video`): RTCRtpTransceiver => peer.addTransceiver(kind, { direction: `sendrecv` });
        arrange({ voice: place(`audio`), camera: place(`video`), screen: place(`video`), screenSound: place(`audio`) });
    };
    const findPlaces = (): void => {
        const [voice, camera, shared, sound] = peer.getTransceivers();
        if (voice === undefined || camera === undefined || shared === undefined || sound === undefined) {
            throw new Error(`the offer has not the four places of a call`);
        }
        arrange({ voice, camera, screen: shared, screenSound: sound });
    };

    /* SETTING IT UP */

    // An address is one of the description it was found for, so it is said after it, however soon it is found.
    const early: SignalDraft[] = [];
    let describing = false;
    const described = (): void => {
        describing = false;
        const found = early.splice(0);
        found.forEach(deps.say);
        if (found.length > 0) {
            addressed.resolve();
        }
    };

    const makeOffer = async (restart: boolean): Promise<string> => {
        if (places === undefined) {
            makePlaces();
            await send();
        }
        const { sdp } = await peer.createOffer({ iceRestart: restart });
        describing = true;
        await peer.setLocalDescription({ type: `offer`, sdp: sdp ?? `` });
        offered = { seq: 0, at: Date.now(), answered: false };
        return peer.localDescription?.sdp ?? sdp ?? ``;
    };
    // Said only until there is a way: one that is known has been measured, which is better than any guess.
    const theirs = (sdp: string): string => (everUp ? sdp : beginningAt(sdp, startKbps(deps.peers())));
    const takeOffer = async (sdp: string, seq: number): Promise<void> => {
        await peer.setRemoteDescription({ type: `offer`, sdp: theirs(sdp) });
        if (places === undefined) {
            findPlaces();
        }
        const answer = await peer.createAnswer();
        await released.promise;
        if (closed) {
            return;
        }
        // The passes for a relay may have come while it rang.
        peer.setConfiguration(deps.config());
        const sending = send();
        describing = true;
        await peer.setLocalDescription(answer);
        deps.say({ kind: `answer`, of: seq, sdp: peer.localDescription?.sdp ?? answer.sdp ?? `` });
        answered.resolve();
        described();
        await sending;
    };
    const takeAnswer = async (sdp: string, of: number): Promise<void> => {
        // One to an offer since replaced by another is let go: that one's own answer follows.
        if (offered?.seq === of && peer.signalingState === `have-local-offer`) {
            offered.answered = true;
            await peer.setRemoteDescription({ type: `answer`, sdp: theirs(sdp) });
            await send();
        }
    };

    /* HEALING */

    const up = (): boolean => peer.connectionState === `connected`;
    const restart = (): void => {
        void next(async () => {
            // One still unanswered is on its way already, for as long as it may take.
            if (offered !== undefined && (offered.answered || Date.now() - offered.at >= HEAL_EVERY_MS)) {
                peer.setConfiguration(deps.config());
                const sdp = await makeOffer(true);
                offered.seq = deps.say({ kind: `offer`, sdp });
                described();
            }
        });
    };
    const heal = (): void => {
        clearTimeout(healing);
        if (closed) {
            return;
        }
        if (deps.offers) {
            restart();
        } else {
            deps.say({ kind: `restart` });
        }
        healing = setTimeout(() => (up() ? undefined : heal()), HEAL_EVERY_MS);
    };

    peer.addEventListener(`icecandidate`, ({ candidate }) => {
        if (candidate !== null && candidate.candidate !== ``) {
            const found: SignalDraft = { kind: `candidate`, candidate: candidate.candidate, mid: candidate.sdpMid, line: candidate.sdpMLineIndex };
            if (describing) {
                early.push(found);
            } else {
                deps.say(found);
                addressed.resolve();
            }
        }
    });
    peer.addEventListener(`connectionstatechange`, () => {
        clearTimeout(healing);
        if (up()) {
            everUp = true;
        } else if (peer.connectionState === `disconnected`) {
            healing = setTimeout(heal, QUIET_MS);
        } else if (peer.connectionState === `failed`) {
            heal();
        }
        deps.changed();
    });

    words.addEventListener(`open`, () => {
        tell({ t: `shows`, ...deps.shows() });
        if (wants !== undefined) {
            tell({ t: `wants`, ...wants });
        }
    });
    words.addEventListener(`message`, ({ data }: MessageEvent<unknown>) => {
        if (typeof data !== `string` || data.length > WORD_MAX) {
            return;
        }
        let said: unknown;
        try {
            said = JSON.parse(data);
        } catch {
            return;
        }
        const word = WordSchema.safeParse(said).data;
        if (word?.t === `shows`) {
            shown = { voice: word.voice, camera: word.camera, screen: word.screen };
            deps.changed();
        } else if (word?.t === `wants`) {
            wanted = { camera: word.camera, screen: word.screen };
            void next(send);
        } else if (word?.t === `bye`) {
            deps.bye();
        }
    });

    /* READING ITS OWN COUNTERS */

    let counted = { lost: 0, received: 0 };
    const figures = async (): Promise<LinkFigures | undefined> => {
        if (!up()) {
            return undefined;
        }
        const report = [...(await peer.getStats()).values()] as Record<string, unknown>[];
        const byId = new Map(report.map((each) => [each[`id`], each]));
        const number = (value: unknown): number => (typeof value === `number` ? value : 0);
        const transport = report.find((each) => each[`type`] === `transport`);
        const pair = byId.get(transport?.[`selectedCandidatePairId`]) ?? report.find((each) => each[`type`] === `candidate-pair` && each[`nominated`] === true && each[`state`] === `succeeded`);
        const voice = report.find((each) => each[`type`] === `inbound-rtp` && each[`kind`] === `audio` && number(each[`packetsReceived`]) > 0);
        const now = { lost: number(voice?.[`packetsLost`]), received: number(voice?.[`packetsReceived`]) };
        const lost = Math.max(0, now.lost - counted.lost);
        const received = Math.max(0, now.received - counted.received);
        counted = now;
        const rtt = pair?.[`currentRoundTripTime`];
        return {
            rtt: typeof rtt === `number` ? Math.round(rtt * 1_000) : undefined,
            loss: lost + received === 0 ? 0 : lost / (lost + received),
            jitter: Math.round(number(voice?.[`jitter`]) * 1_000),
            relayed: [pair?.[`localCandidateId`], pair?.[`remoteCandidateId`]].some((id) => byId.get(id)?.[`candidateType`] === `relay`),
        };
    };

    return {
        offer: async () => {
            let sdp = ``;
            await next(async () => {
                sdp = await makeOffer(false);
                described();
            });
            return sdp;
        },
        offered: (seq) => {
            if (offered !== undefined) {
                offered.seq = seq;
            }
        },
        hear: (signal) => {
            if (signal.kind === `offer`) {
                void next(() => takeOffer(signal.sdp, signal.seq));
            } else if (signal.kind === `answer`) {
                void next(() => takeAnswer(signal.sdp, signal.of));
            } else if (signal.kind === `candidate`) {
                void next(() => peer.addIceCandidate({ candidate: signal.candidate, sdpMid: signal.mid, sdpMLineIndex: signal.line }));
            } else if (deps.offers) {
                restart();
            }
        },
        release: async () => {
            released.resolve();
            await answered.promise;
            await within(addressed.promise, FIRST_ADDRESS_MS, undefined);
        },
        heal,
        refresh: () => {
            tell({ t: `shows`, ...deps.shows() });
            void next(send);
        },
        want: (now) => {
            if (wants?.camera !== now.camera || wants.screen !== now.screen) {
                wants = now;
                tell({ t: `wants`, ...now });
            }
        },
        state: () => (closed ? `closed` : up() ? `connected` : everUp ? `reconnecting` : `connecting`),
        shown: () => shown,
        person,
        screen,
        loudness: () => places?.voice.receiver.getSynchronizationSources?.()[0]?.audioLevel ?? 0,
        figures,
        close: (said) => {
            if (closed) {
                return;
            }
            if (said) {
                tell({ t: `bye` });
            }
            closed = true;
            clearTimeout(healing);
            released.resolve();
            // The last word leaves before the way it goes by is taken down.
            if (said && words.readyState === `open`) {
                setTimeout(() => peer.close(), 200);
            } else {
                peer.close();
            }
        },
    };
};

/** What this browser can be sent, asked once: which codecs, and which of them its hardware has a decoder for. */
let known: Promise<Codecs> | undefined;
export const browserCodecs = (): Promise<Codecs> => {
    known ??= (async () => {
        const list = (kind: `audio` | `video`): readonly RTCRtpCodec[] => (`RTCRtpReceiver` in globalThis ? (RTCRtpReceiver.getCapabilities(kind)?.codecs ?? []) : []);
        const picture = list(`video`);
        const names = [...new Set(picture.map((codec) => codec.mimeType.toLowerCase()))].filter((name) => /\/(?:vp8|vp9|h264|h265|av1)$/.test(name));
        const helped = await Promise.all(
            names.map(async (name) => {
                // a browser that cannot say has no chip as far as anybody knows.
                const info = await navigator.mediaCapabilities
                    ?.decodingInfo({ type: `webrtc`, video: { contentType: name, width: 1_280, height: 720, bitrate: 1_700_000, framerate: 30 } })
                    .catch(() => undefined);
                return info?.supported === true && info.powerEfficient ? [name] : [];
            }),
        );
        return { voice: list(`audio`), picture, helped: new Set(helped.flat()) };
    })();
    return known;
};
