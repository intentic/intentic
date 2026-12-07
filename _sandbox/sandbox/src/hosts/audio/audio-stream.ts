import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { AudioHold } from "../remote/remote-access.js";
import type { AudioEndReason, QueuedReader, StreamEvent } from "./audio-reader.js";
import type { DeviceAudioFrame } from "./device-audio-frames.js";
import { opusPacketSamples } from "./opus-packet.js";
import type { RemotedAudio } from "./remoted-audio.js";

/* ONE DEVICE STREAM PER SOURCE, SHARED BY EVERY READER OF IT. Opened on the computer when the first reader opens and
   closed the moment the last one closes, so the computer's "listening" indicator is on exactly while something here
   reads. It holds the device's remoted up for audio (remote-access.ts `holdAudio`) for as long as it lives.

   A stream that drops (the body cut or gone quiet, remoted shutting down or failing) is opened again with backoff while
   readers remain, and they read `reconnecting`, then a `gap` for the hole once sound is back. The source's switch going
   off ends every reader (`revoked`, or `refused` when it was off at a reopen), and so does the source going away for good
   (`lost`: a program that exited). Before the stream was ever heard, FIRST_TRIES failures end it instead, saying why: a
   computer that never opened it is not going to by being asked forever.

   Each stream is in the audit log as it opens on the computer and as it closes (`device.audio.stream.*`): the source,
   the conversations that read it, how long it ran. Never the sound. */

// The waits between reopens; the last repeats while readers remain.
export const BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const;
export const FIRST_TRIES = 3;

// Who a reader reads for: the conversation whose agent opened it, else what opened it ("host-audio in a terminal").
export interface AudioReaderBy {
    readonly conversationId?: string;
    readonly label: string;
}

export interface StreamReader {
    readonly queued: QueuedReader;
    readonly by: AudioReaderBy;
}

export interface StreamDeps {
    readonly hold: AudioHold;
    readonly remoted: (uplinkId: string) => RemotedAudio;
    // Resolves after `ms`, or at once when `signal` aborts.
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly now: () => number;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info">;
    // A refusal naming its switch, in the owner's words (audio-listing.ts).
    readonly refusedWords: (device: string, refusal: { readonly error: string; readonly switch?: "hearOutput" | "hearMic" }) => string;
    // Readers or liveness changed; and the stream closed for good.
    readonly changed: () => void;
    readonly closed: () => void;
}

export interface DeviceStream {
    readonly ref: string;
    readonly live: () => boolean;
    readonly readers: () => number;
    // When it was first heard on the computer, for the status.
    readonly since: () => number | undefined;
    readonly conversations: () => readonly string[];
    readonly add: (reader: StreamReader) => void;
    // The reader closed itself; the last one closes the stream at once.
    readonly remove: (reader: StreamReader) => void;
}

type Verdict = { readonly kind: "go" } | { readonly kind: "end"; readonly reason: AudioEndReason; readonly message?: string } | { readonly kind: "retry"; readonly reason: string };

interface StreamState {
    readonly ref: string;
    readonly device: string;
    readonly source: string;
    readonly channels: 1 | 2;
    readonly deps: StreamDeps;
    readonly readers: Set<StreamReader>;
    readonly abort: AbortController;
    readonly conversations: Set<string>;
    closed: boolean;
    // The current connection's hello was heard.
    connected: boolean;
    // `start` went to the readers.
    started: boolean;
    openedAt: number | undefined;
    // What the hello said the stream is, for a reader that joins after it.
    heard: { readonly label: string; readonly channels: 1 | 2 } | undefined;
    clock: { readonly monoNs: bigint; readonly wallMs: number } | undefined;
    lastSeq: number | undefined;
    // Wall time the last sound (or tick) reached, at the computer: where a reconnect's or an overrun's gap starts.
    heardMs: number | undefined;
    // A reconnect's gap, opened when the stream dropped after being heard, closed by the first sound after it.
    gapFrom: number | undefined;
}

const SYSTEM: AuditActor = { kind: "system", reason: "the sandbox's audio broker" };

const actorOf = (by: AudioReaderBy): AuditActor => (by.conversationId === undefined ? { kind: "system", reason: by.label } : { kind: "agent", conversationId: by.conversationId });

const broadcast = (state: StreamState, event: StreamEvent): void => {
    for (const reader of state.readers) {
        reader.queued.push(event);
    }
};

const wallOf = (state: StreamState, monoNs: bigint): number =>
    state.clock === undefined ? state.deps.now() : state.clock.wallMs + Number(monoNs - state.clock.monoNs) / 1_000_000;

// The hole a reconnect left, closed by the first sound or tick after it.
const closeGap = (state: StreamState, wallMs: number): void => {
    if (state.gapFrom !== undefined) {
        broadcast(state, { kind: "gap", fromMs: state.gapFrom, toMs: Math.max(state.gapFrom, wallMs), reason: "reconnecting" });
        state.gapFrom = undefined;
    }
};

const hello = (state: StreamState, frame: Extract<DeviceAudioFrame, { type: "hello" }>): void => {
    state.clock = { monoNs: BigInt(frame.hello.clock.monoNs), wallMs: frame.hello.clock.wallMs };
    state.connected = true;
    state.lastSeq = undefined;
    state.heard = { label: frame.hello.label, channels: frame.hello.channels };
    if (!state.started) {
        state.started = true;
        state.openedAt = state.deps.now();
        broadcast(state, { kind: "start", ...state.heard });
        const first = state.readers.values().next().value;
        state.deps.audit({
            actor: first === undefined ? SYSTEM : actorOf(first.by),
            action: "device.audio.stream.open",
            target: state.ref,
            details: { source: state.ref, label: frame.hello.label, conversations: [...state.conversations] },
        });
    }
    state.deps.changed();
};

const audio = (state: StreamState, frame: Extract<DeviceAudioFrame, { type: "audio" }>): void => {
    const wallMs = wallOf(state, frame.monoNs);
    closeGap(state, wallMs);
    if (state.lastSeq !== undefined && frame.seq > state.lastSeq + 1) {
        broadcast(state, { kind: "gap", fromMs: state.heardMs ?? wallMs, toMs: wallMs, reason: "overrun" });
    }
    const samples = opusPacketSamples(frame.packet);
    broadcast(state, { kind: "packet", packet: frame.packet, wallMs, samples });
    state.lastSeq = frame.seq;
    state.heardMs = wallMs + samples / 48;
};

// What one frame does to the stream, and whether it goes on.
const onFrame = (state: StreamState, frame: DeviceAudioFrame): Verdict => {
    if (frame.type === "hello") {
        hello(state, frame);
    } else if (frame.type === "audio") {
        audio(state, frame);
    } else if (frame.type === "tick") {
        const wallMs = wallOf(state, frame.monoNs);
        closeGap(state, wallMs);
        broadcast(state, { kind: "tick", wallMs });
        state.heardMs = Math.max(state.heardMs ?? wallMs, wallMs);
    } else if (frame.type === "event") {
        const { event } = frame;
        const now = state.deps.now();
        if (event.kind === "overrun") {
            const fromMs = state.heardMs ?? now - event.droppedMs;
            broadcast(state, { kind: "gap", fromMs, toMs: fromMs + event.droppedMs, reason: "overrun" });
        } else if (event.kind === "device-changed") {
            broadcast(state, { kind: "device-changed", label: event.label });
        } else {
            broadcast(state, { kind: event.kind, wallMs: now });
        }
    } else if (frame.reason === "revoked") {
        return { kind: "end", reason: "revoked", message: frame.message ?? `the switch that lets this sandbox hear "${state.device}" was turned off` };
    } else if (frame.reason === "lost" && frame.cut !== true) {
        return { kind: "end", reason: "lost", message: frame.message ?? `"${state.ref}" went away on the computer` };
    } else {
        return { kind: "retry", reason: frame.cut === true ? "the stream from the computer dropped" : (frame.message ?? `the computer ended the stream (${frame.reason})`) };
    }
    return { kind: "go" };
};

// One connection, start to drop: what ends it, and whether it was heard at all.
const connectOnce = async (state: StreamState): Promise<{ readonly verdict: Exclude<Verdict, { kind: "go" }>; readonly heard: boolean }> => {
    let uplinkId: string;
    try {
        uplinkId = await state.deps.hold.up();
    } catch (error) {
        return { verdict: { kind: "retry", reason: errorMessage(error) }, heard: false };
    }
    const opened = await state.deps.remoted(uplinkId).stream({ source: state.source, channels: state.channels, signal: state.abort.signal });
    if (!opened.ok) {
        if (opened.status === 403) {
            return { verdict: { kind: "end", reason: "refused", message: state.deps.refusedWords(state.device, opened) }, heard: false };
        }
        // No such source (a program that exited), not on this platform, or an ask remoted cannot read: asking again
        // changes nothing.
        if (opened.status === 400 || opened.status === 404 || opened.status === 501) {
            return { verdict: { kind: "end", reason: opened.status === 404 ? "lost" : "error", message: opened.error }, heard: false };
        }
        return { verdict: { kind: "retry", reason: opened.error }, heard: false };
    }
    let heard = false;
    for await (const frame of opened.frames) {
        const verdict = onFrame(state, frame);
        heard ||= frame.type === "hello";
        if (verdict.kind !== "go") {
            return { verdict, heard };
        }
    }
    return { verdict: { kind: "retry", reason: "the stream from the computer ended" }, heard };
};

const close = (state: StreamState, reason: string): void => {
    if (state.closed) {
        return;
    }
    state.closed = true;
    state.abort.abort();
    state.deps.hold.release();
    if (state.openedAt !== undefined) {
        state.deps.audit({
            actor: SYSTEM,
            action: "device.audio.stream.close",
            target: state.ref,
            details: { source: state.ref, durationMs: state.deps.now() - state.openedAt, reason, conversations: [...state.conversations] },
        });
    }
    state.deps.closed();
    state.deps.changed();
};

const endAll = (state: StreamState, reason: AudioEndReason, message: string | undefined): void => {
    broadcast(state, { kind: "end", reason, ...opt("message", message) });
    state.readers.clear();
    close(state, reason);
};

const run = async (state: StreamState): Promise<void> => {
    let failures = 0;
    // allow(product-polling): reconnect backoff after a device stream dropped; each try waits on the stream's own events.
    while (!state.closed) {
        const { verdict, heard } = await connectOnce(state);
        if (state.closed) {
            return;
        }
        if (verdict.kind === "end") {
            endAll(state, verdict.reason, verdict.message);
            return;
        }
        failures = heard ? 0 : failures + 1;
        if (!state.started && failures >= FIRST_TRIES) {
            endAll(state, "error", verdict.reason);
            return;
        }
        if (state.connected) {
            state.connected = false;
            state.gapFrom = state.heardMs ?? state.deps.now();
            state.deps.changed();
        }
        state.deps.logger.info({ source: state.ref, reason: verdict.reason }, "audio: the device stream dropped; opening it again");
        broadcast(state, { kind: "reconnecting", wallMs: state.deps.now(), reason: verdict.reason });
        await state.deps.wait(BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 30_000, state.abort.signal);
    }
};

/** A source's device stream, opened now for its first reader's channels. */
export const openDeviceStream = (ref: { readonly ref: string; readonly device: string; readonly source: string }, channels: 1 | 2, deps: StreamDeps): DeviceStream => {
    const state: StreamState = {
        ...ref,
        channels,
        deps,
        readers: new Set(),
        abort: new AbortController(),
        conversations: new Set(),
        closed: false,
        connected: false,
        started: false,
        openedAt: undefined,
        heard: undefined,
        clock: undefined,
        lastSeq: undefined,
        heardMs: undefined,
        gapFrom: undefined,
    };
    // Started on the next turn, so the first reader is added before anything is heard.
    queueMicrotask(() => {
        void run(state).catch((error: Error) => endAll(state, "error", error.message));
    });
    return {
        ref: ref.ref,
        live: () => state.connected && !state.closed,
        readers: () => state.readers.size,
        since: () => state.openedAt,
        conversations: () => [...state.conversations],
        add: (reader) => {
            state.readers.add(reader);
            if (reader.by.conversationId !== undefined) {
                state.conversations.add(reader.by.conversationId);
            }
            if (state.heard !== undefined) {
                reader.queued.push({ kind: "start", ...state.heard });
            }
            deps.changed();
        },
        remove: (reader) => {
            if (!state.readers.delete(reader)) {
                return;
            }
            reader.queued.finish("closed");
            if (state.readers.size === 0) {
                close(state, "closed");
            } else {
                deps.changed();
            }
        },
    };
};
