import { DEVICE_AUDIO_FRAME_MS, DEVICE_AUDIO_SAMPLE_RATE } from "@intentic/sandbox-contract/schemas/device-audio";
import { opt } from "../../opt.js";

/* ONE READER OF A DEVICE STREAM (audio-stream.ts fans each stream out to its readers). The stream hands every reader the
   same events, already in wall time at the computer (the hello's clock mapping); each reader queues them, bounded, and
   turns them into what it asked for as it is read: PCM at its own rate and channels, decoded by its own Opus decoder, or
   the device's Opus packets as they came.

   A reader that falls behind loses its OLDEST sound, never the newest, and reads a `gap` (`overrun`) for what it lost:
   one slow consumer (a transcriber on a busy box) never holds up the stream, the other readers, or the computer.
   Silence is not sent by the computer; with `silence: "fill"` (the default) a PCM reader gets zeros for it, so a file or
   a Pulse source runs in real time; with `skip` it gets only the sound, each chunk at its own wall time, and a `tick` as
   time passes. Time the stream was paused or reconnecting is never filled: it is a `paused`/`resumed` pair or a `gap`. */

// What the stream hands each reader.
export type StreamEvent =
    | { readonly kind: "start"; readonly label: string; readonly channels: 1 | 2 }
    // One Opus packet, its first sample at wallMs; `samples` per channel at 48 kHz.
    | { readonly kind: "packet"; readonly packet: Uint8Array; readonly wallMs: number; readonly samples: number }
    | { readonly kind: "tick"; readonly wallMs: number }
    | { readonly kind: "gap"; readonly fromMs: number; readonly toMs: number; readonly reason: AudioGapReason }
    | { readonly kind: "paused"; readonly wallMs: number }
    | { readonly kind: "resumed"; readonly wallMs: number }
    | { readonly kind: "reconnecting"; readonly wallMs: number; readonly reason: string }
    | { readonly kind: "device-changed"; readonly label: string }
    | { readonly kind: "end"; readonly reason: AudioEndReason; readonly message?: string };

// Why nothing could be heard for a while: the stream dropped and came back, or sound was dropped to keep up (the
// computer's, or this reader's own queue). The contract's TranscriptEvent `gap` reasons, less `paused`, which is a pair.
export type AudioGapReason = "reconnecting" | "overrun";

// Why a reader ended: it closed itself, its source's switch went off mid-stream (`revoked`) or was off (`refused`), the
// source went away for good (`lost`), or the stream failed in a way a reconnect would not fix (`error`).
export type AudioEndReason = "closed" | "revoked" | "refused" | "lost" | "error";

export type AudioItem =
    // First: what the device stream is. `channels` is the device's, not this reader's.
    | { readonly type: "start"; readonly label: string; readonly channels: 1 | 2 }
    // Interleaved samples at the reader's rate and channels, the first at wallMs.
    | { readonly type: "pcm"; readonly pcm: Int16Array; readonly wallMs: number }
    // The device's own packet (an `opus` reader): 48 kHz, `samples` per channel, the first at wallMs.
    | { readonly type: "opus"; readonly packet: Uint8Array; readonly wallMs: number; readonly samples: number }
    | { readonly type: "tick"; readonly wallMs: number }
    | { readonly type: "gap"; readonly fromMs: number; readonly toMs: number; readonly reason: AudioGapReason }
    | { readonly type: "paused"; readonly wallMs: number }
    | { readonly type: "resumed"; readonly wallMs: number }
    // The device stream dropped and is being opened again; a `gap` follows once it is back.
    | { readonly type: "reconnecting"; readonly wallMs: number; readonly reason: string }
    | { readonly type: "device-changed"; readonly label: string }
    | { readonly type: "end"; readonly reason: AudioEndReason; readonly message?: string };

export interface ReaderFormat {
    readonly mode: "pcm" | "opus";
    readonly rate: number;
    readonly channels: 1 | 2;
    readonly silence: "fill" | "skip";
    // The most sound queued before the oldest is dropped, in milliseconds.
    readonly queueMs: number;
}

export type Decode = (packet: Uint8Array) => Int16Array;

// A fill shorter than this is jitter in the computer's timestamps, not silence.
const FILL_AFTER_MS = 25;
// The most silence one fill makes, in chunks of at most a second: ticks come every second, so more is a clock jump.
const FILL_MAX_MS = 10_000;
const FILL_CHUNK_MS = 1_000;

const isSound = (event: StreamEvent): boolean => event.kind === "packet" || event.kind === "tick";

export interface QueuedReader {
    readonly push: (event: StreamEvent) => void;
    // The next item, undefined once the end was read; waits while there is nothing.
    readonly next: () => Promise<AudioItem | undefined>;
    // Ends the reader now: what is queued is dropped, and `next` answers the end.
    readonly finish: (reason: AudioEndReason, message?: string) => void;
    readonly ended: () => boolean;
}

interface ReaderState {
    readonly format: ReaderFormat;
    readonly decoder: (rate: number, channels: 1 | 2) => Decode;
    readonly queue: StreamEvent[];
    readonly out: AudioItem[];
    readonly maxSound: number;
    // Packets and ticks queued: what the bound counts.
    sound: number;
    // The span this reader lost to its bound since it last read, said as one gap.
    dropped: { fromMs: number; toMs: number } | undefined;
    // An end is queued: nothing more is taken.
    ended: boolean;
    // The end was read: `next` answers undefined.
    finished: boolean;
    wake: (() => void) | undefined;
    decode: Decode | undefined;
    // Where the next PCM sample falls, for a fill; undefined after anything that is not to be filled across.
    nextMs: number | undefined;
}

const signal = (state: ReaderState): void => {
    const waiting = state.wake;
    state.wake = undefined;
    waiting?.();
};

// Drops the oldest packet or tick, widening the lost span; false when there is none to drop.
const dropOldest = (state: ReaderState): boolean => {
    const at = state.queue.findIndex(isSound);
    const [gone] = at === -1 ? [] : state.queue.splice(at, 1);
    if (gone?.kind !== "packet" && gone?.kind !== "tick") {
        return false;
    }
    state.sound -= 1;
    const toMs = gone.kind === "packet" ? gone.wallMs + (gone.samples * 1000) / DEVICE_AUDIO_SAMPLE_RATE : gone.wallMs;
    state.dropped = { fromMs: state.dropped?.fromMs ?? gone.wallMs, toMs: Math.max(state.dropped?.toMs ?? toMs, toMs) };
    return true;
};

// Zeros from where the last sound ended up to `untilMs`, at most FILL_MAX_MS of them.
const zeros = (state: ReaderState, untilMs: number): void => {
    if (state.nextMs === undefined) {
        return;
    }
    const { rate, channels } = state.format;
    let from = state.nextMs;
    const until = Math.min(untilMs, from + FILL_MAX_MS);
    while (until - from > FILL_AFTER_MS) {
        const frames = Math.round((Math.min(FILL_CHUNK_MS, until - from) * rate) / 1000);
        state.out.push({ type: "pcm", pcm: new Int16Array(frames * channels), wallMs: from });
        from += (frames * 1000) / rate;
    }
    state.nextMs = from;
};

const packet = (state: ReaderState, event: Extract<StreamEvent, { kind: "packet" }>): void => {
    const { format } = state;
    if (format.mode === "opus") {
        state.out.push({ type: "opus", packet: event.packet, wallMs: event.wallMs, samples: event.samples });
        return;
    }
    if (format.silence === "fill") {
        zeros(state, event.wallMs);
    }
    state.decode ??= state.decoder(format.rate, format.channels);
    const pcm = state.decode(event.packet);
    state.out.push({ type: "pcm", pcm, wallMs: event.wallMs });
    state.nextMs = event.wallMs + (pcm.length / format.channels / format.rate) * 1000;
};

const tick = (state: ReaderState, wallMs: number): void => {
    if (state.format.mode === "pcm" && state.format.silence === "fill") {
        if (state.nextMs === undefined) {
            state.nextMs = wallMs;
        } else {
            zeros(state, wallMs);
        }
    }
    state.out.push({ type: "tick", wallMs });
};

// A stream event, as the items this reader reads.
const turn = (state: ReaderState, event: StreamEvent): void => {
    if (event.kind === "packet") {
        packet(state, event);
        return;
    }
    if (event.kind === "tick") {
        tick(state, event.wallMs);
        return;
    }
    // Nothing is filled across a gap, a pause or a reconnect.
    if (event.kind === "gap" || event.kind === "paused" || event.kind === "reconnecting") {
        state.nextMs = undefined;
    }
    const { kind, ...rest } = event;
    // SAFETY: every other event is its item under `type` instead of `kind`, field for field.
    state.out.push({ type: kind, ...rest } as AudioItem);
};

const push = (state: ReaderState, event: StreamEvent): void => {
    if (state.ended) {
        return;
    }
    state.ended = event.kind === "end";
    state.queue.push(event);
    if (isSound(event)) {
        state.sound += 1;
        while (state.sound > state.maxSound && dropOldest(state)) {
            // Each pass drops one.
        }
    }
    signal(state);
};

const next = async (state: ReaderState): Promise<AudioItem | undefined> => {
    for (;;) {
        const item = state.out.shift();
        if (item !== undefined) {
            state.finished ||= item.type === "end";
            return item;
        }
        if (state.finished) {
            return undefined;
        }
        if (state.dropped !== undefined) {
            const { fromMs, toMs } = state.dropped;
            state.dropped = undefined;
            state.nextMs = undefined;
            state.out.push({ type: "gap", fromMs, toMs, reason: "overrun" });
            continue;
        }
        const event = state.queue.shift();
        if (event === undefined) {
            await new Promise<void>((resolve) => {
                state.wake = resolve;
            });
            continue;
        }
        if (isSound(event)) {
            state.sound -= 1;
        }
        turn(state, event);
    }
};

const finish = (state: ReaderState, reason: AudioEndReason, message: string | undefined): void => {
    if (state.finished) {
        return;
    }
    state.queue.length = 0;
    state.out.length = 0;
    state.sound = 0;
    state.dropped = undefined;
    state.ended = true;
    state.queue.push({ kind: "end", reason, ...opt("message", message) });
    signal(state);
};

/** One reader's queue and its decoding. `decoder` is made on the first packet a PCM reader reads. */
export const queuedReader = (format: ReaderFormat, decoder: (rate: number, channels: 1 | 2) => Decode): QueuedReader => {
    const state: ReaderState = {
        format,
        decoder,
        queue: [],
        out: [],
        maxSound: Math.max(1, Math.ceil(format.queueMs / DEVICE_AUDIO_FRAME_MS)),
        sound: 0,
        dropped: undefined,
        ended: false,
        finished: false,
        wake: undefined,
        decode: undefined,
        nextMs: undefined,
    };
    return {
        push: (event) => push(state, event),
        next: () => next(state),
        finish: (reason, message) => finish(state, reason, message),
        ended: () => state.ended,
    };
};
