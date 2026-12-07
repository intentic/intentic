import { setTimeout as sleep } from "node:timers/promises";
import { type AudioSource, parseAudioSourceRef } from "@intentic/sandbox-contract/schemas/audio";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEVICE_AUDIO_SWITCH, type DeviceAudioSource, DeviceAudioSourceKindSchema } from "@intentic/sandbox-contract/schemas/device-audio";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { AudioHold, CardHears } from "../remote/remote-access.js";
import { deviceListing, refusedWords, switchOffWords } from "./audio-listing.js";
import { type AudioItem, type Decode, queuedReader, type ReaderFormat } from "./audio-reader.js";
import { type AudioReaderBy, type DeviceStream, openDeviceStream, type StreamReader } from "./audio-stream.js";
import type { RemotedAudio } from "./remoted-audio.js";

/* THE SANDBOX'S EARS ON THE OWNER'S COMPUTERS (2026-12-01; schemas/audio.ts says what it offers). `sources()` lists every
   device's sources, granted or not (audio-listing.ts); `open(ref, format)` hands back a reader of one, sharing the one
   device stream per source among every reader (audio-stream.ts), each reader with its own bounded queue and decoder
   (audio-reader.ts); `subscribe` hears streams open, change and close. What reads it: `host-audio` and the PulseAudio
   sources (audio.routes.ts, pulse/audio-pulse.ts), and the listening sessions (listening.ts) the `audio` tools start.

   The switches are the computer's to enforce (remoted refuses a stream whose switch is off, and ends one whose switch
   goes off); the broker checks the card first only to say so at once, in the owner's words, without starting anything. */

// Opus's own rates: what a reader may ask for.
export const AUDIO_RATES: ReadonlySet<number> = new Set([8_000, 12_000, 16_000, 24_000, 48_000]);

const DEFAULT_FORMAT: ReaderFormat = { mode: "pcm", rate: 16_000, channels: 1, silence: "fill", queueMs: 5_000 };

export interface AudioOpenOptions {
    readonly rate?: number;
    readonly channels?: 1 | 2;
    // `opus`: the device's packets as they came, for a reader that muxes them (Ogg) rather than decoding.
    readonly mode?: "pcm" | "opus";
    readonly silence?: "fill" | "skip";
    readonly queueMs?: number;
    readonly by?: AudioReaderBy;
}

export interface AudioReader extends AsyncIterable<AudioItem> {
    readonly ref: string;
    // The next item; undefined once the end was read.
    readonly next: () => Promise<AudioItem | undefined>;
    // Stops reading; the last reader of a source closes its device stream at once.
    readonly close: () => void;
}

// Why a source cannot be opened, with the status a route answers it on.
export class AudioRefused extends Error {
    constructor(
        readonly status: 400 | 403 | 404 | 409,
        message: string,
    ) {
        super(message);
        this.name = "AudioRefused";
    }
}

export interface AudioStreamStatus {
    readonly ref: string;
    readonly live: boolean;
    readonly readers: number;
    readonly since?: number;
    readonly conversations: readonly string[];
}

export interface AudioChange {
    readonly ref: string;
    readonly live: boolean;
    readonly readers: number;
}

export interface AudioBroker {
    readonly sources: () => Promise<AudioSource[]>;
    readonly open: (ref: string, options?: AudioOpenOptions) => Promise<AudioReader>;
    readonly subscribe: (listener: (change: AudioChange) => void) => () => void;
    readonly streams: () => AudioStreamStatus[];
    // The Pulse source a granted ref is offered as (pulse/audio-pulse.ts), for the listing; undefined while there is none.
    readonly usePulse: (sourceOf: ((ref: string) => string | undefined) | undefined) => void;
}

export interface AudioBrokerDeps {
    // Every device connection that might be heard: the hub's known ones and the device cards.
    readonly devices: () => Promise<readonly string[]>;
    // Offline, or an agent too old to be heard (remote-device.ts `audioRefusal`).
    readonly refusal: (device: string) => string | undefined;
    readonly cardHears: (device: string) => Promise<CardHears>;
    // remoted's own listing, asked only while its uplink is up; undefined otherwise or for no answer.
    readonly listed: (device: string) => Promise<DeviceAudioSource[] | undefined>;
    readonly hold: (device: string) => AudioHold;
    readonly remoted: (uplinkId: string) => RemotedAudio;
    readonly decoder: (rate: number, channels: 1 | 2) => Decode;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info">;
    readonly now?: () => number;
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

// A device name a ref can carry: a native connection's (a card id), never a distro's `rog::wsl:…`.
const REF_DEVICE = /^[A-Za-z0-9_-]{1,64}$/u;

const realWait = async (ms: number, signal: AbortSignal): Promise<void> => {
    // allow(silent-catch): an abort is the stream closing mid-wait, which ends the wait as it should; nothing else rejects
    await sleep(ms, undefined, { signal }).catch(() => undefined);
};

/** A reader's format from what it asked; throws AudioRefused (400) for one no decoder serves. Pure. */
const formatOf = (options: AudioOpenOptions): ReaderFormat => {
    const format: ReaderFormat = {
        mode: options.mode ?? DEFAULT_FORMAT.mode,
        rate: options.rate ?? DEFAULT_FORMAT.rate,
        channels: options.channels ?? DEFAULT_FORMAT.channels,
        silence: options.silence ?? DEFAULT_FORMAT.silence,
        queueMs: Math.max(100, Math.min(60_000, options.queueMs ?? DEFAULT_FORMAT.queueMs)),
    };
    if (!AUDIO_RATES.has(format.rate)) {
        throw new AudioRefused(400, `a rate of ${format.rate} Hz cannot be decoded: ask for ${[...AUDIO_RATES].join(", ")}`);
    }
    return format;
};

interface BrokerState {
    readonly deps: AudioBrokerDeps;
    readonly now: () => number;
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly streams: Map<string, DeviceStream>;
    readonly listeners: Set<(change: AudioChange) => void>;
    pulseSource: ((ref: string) => string | undefined) | undefined;
}

const notify = (state: BrokerState, ref: string): void => {
    const stream = state.streams.get(ref);
    const change = { ref, live: stream?.live() ?? false, readers: stream?.readers() ?? 0 };
    for (const listener of state.listeners) {
        listener(change);
    }
};

const sources = async (state: BrokerState): Promise<AudioSource[]> => {
    const devices = [...new Set(await state.deps.devices())].filter((device) => REF_DEVICE.test(device)).toSorted();
    const live = {
        live: (ref: string) => ({ live: state.streams.get(ref)?.live() ?? false, readers: state.streams.get(ref)?.readers() ?? 0 }),
        pulseSource: (ref: string) => state.pulseSource?.(ref),
    };
    const listed = await Promise.all(
        devices.map(async (device) => {
            const refusal = state.deps.refusal(device);
            const [hears, said] = await Promise.all([
                // allow(silent-catch): cards that cannot be read hear nothing, and the listing says the switch is off
                state.deps.cardHears(device).catch(() => ({ hearOutput: false, hearMic: false })),
                // allow(silent-catch): remoted not answering is what the card's own listing is for, below
                refusal === undefined ? state.deps.listed(device).catch(() => undefined) : undefined,
            ]);
            return deviceListing({ device, refusal, hears, listed: said }, live);
        }),
    );
    return listed.flat();
};

// Why `ref` cannot be opened, from what is held of its device and card; nothing is asked of the computer.
const refusalOf = async (state: BrokerState, ref: string): Promise<{ readonly device: string; readonly source: string }> => {
    const parsed = parseAudioSourceRef(ref);
    if (parsed === undefined) {
        throw new AudioRefused(
            400,
            `"${ref}" is not a source: name one as <device>:output, <device>:mic, <device>:output:<endpoint>, <device>:mic:<endpoint> or <device>:app:<pid> (host-audio sources lists them)`,
        );
    }
    const known = await state.deps.devices();
    if (!known.includes(parsed.device)) {
        throw new AudioRefused(404, `no computer called "${parsed.device}" is connected to this sandbox`);
    }
    const refused = state.deps.refusal(parsed.device);
    if (refused !== undefined) {
        throw new AudioRefused(409, refused);
    }
    const kind = DeviceAudioSourceKindSchema.parse(parsed.source.split(":")[0]);
    const hears = await state.deps.cardHears(parsed.device);
    if (!hears[DEVICE_AUDIO_SWITCH[kind]]) {
        throw new AudioRefused(403, switchOffWords(parsed.device, DEVICE_AUDIO_SWITCH[kind]));
    }
    return parsed;
};

const streamFor = (state: BrokerState, ref: string, parsed: { readonly device: string; readonly source: string }, channels: 1 | 2): DeviceStream => {
    const open = state.streams.get(ref);
    if (open !== undefined) {
        return open;
    }
    const stream = openDeviceStream({ ref, ...parsed }, channels, {
        hold: state.deps.hold(parsed.device),
        remoted: state.deps.remoted,
        wait: state.wait,
        now: state.now,
        audit: state.deps.audit,
        logger: state.deps.logger,
        refusedWords,
        changed: () => notify(state, ref),
        closed: () => {
            if (state.streams.get(ref) === stream) {
                state.streams.delete(ref);
            }
        },
    });
    state.streams.set(ref, stream);
    return stream;
};

const open = async (state: BrokerState, ref: string, options: AudioOpenOptions): Promise<AudioReader> => {
    const format = formatOf(options);
    const parsed = await refusalOf(state, ref);
    const queued = queuedReader(format, state.deps.decoder);
    const member: StreamReader = { queued, by: options.by ?? { label: "the sandbox" } };
    const stream = streamFor(state, ref, parsed, format.channels);
    stream.add(member);
    const close = (): void => stream.remove(member);
    return {
        ref,
        next: queued.next,
        close,
        [Symbol.asyncIterator]: () => ({
            next: async () => {
                const item = await queued.next();
                return item === undefined ? { done: true, value: undefined } : { done: false, value: item };
            },
            return: async () => {
                close();
                return { done: true, value: undefined };
            },
        }),
    };
};

export const createAudioBroker = (deps: AudioBrokerDeps): AudioBroker => {
    const state: BrokerState = { deps, now: deps.now ?? Date.now, wait: deps.wait ?? realWait, streams: new Map(), listeners: new Set(), pulseSource: undefined };
    return {
        sources: () => sources(state),
        open: (ref, options = {}) => open(state, ref, options),
        subscribe: (listener) => {
            state.listeners.add(listener);
            return () => state.listeners.delete(listener);
        },
        streams: () =>
            [...state.streams.values()].map((stream) => ({
                ref: stream.ref,
                live: stream.live(),
                readers: stream.readers(),
                ...opt("since", stream.since()),
                conversations: stream.conversations(),
            })),
        usePulse: (sourceOf) => {
            state.pulseSource = sourceOf;
        },
    };
};
