import { open } from "node:fs/promises";
import type { ListeningSession, ListeningStopReason, TranscriptEvent, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import type { Listener, ListenerError, ListenedSegment } from "@intentic/speech/listen";
import { opt } from "../../opt.js";
import type { AudioReader } from "./audio-broker.js";
import { formatWriter } from "./audio-formats.js";
import type { StreamEndReason } from "../remote/sensor-stream.js";
import type { AudioItem } from "./audio-reader.js";

/* ONE LISTENING SESSION WHILE IT RUNS (listening.ts starts and stops them). Its PCM reader of the source feeds the speech
   listener: sound at its wall time, and a tick as time passes with nothing played, so a phrase closes when the sound
   stops (the reader skips silence rather than filling it, so hours of quiet cost the detector nothing). What the stream
   says of itself becomes the transcript's `gap`s and notes; how it ends, the session's stop reason. A session asked to
   record has a second reader of the device's own Opus packets, muxed into Ogg as they come. */

// What a running session tells its owner (listening.ts): each event to append, a final segment, a partial, a state, and
// that it must stop.
export interface RunHooks {
    readonly append: (event: TranscriptEvent) => void;
    readonly final: (segment: TranscriptSegment) => void;
    readonly partial: (segment: TranscriptSegment) => void;
    readonly state: (state: "listening" | "reconnecting", label?: string) => void;
    readonly end: (reason: ListeningStopReason, message?: string) => void;
}

const iso = (ms: number): string => new Date(ms).toISOString();

// Why the reader ended, as the session's stop reason; undefined for a close the session made itself.
const STOP_OF_END = {
    closed: undefined,
    revoked: "revoked",
    refused: "revoked",
    lost: "lost",
    error: "error",
} as const satisfies Record<StreamEndReason, ListeningStopReason | undefined>;

const FLOAT_OF_INT16 = 1 / 32_768;

const floats = (pcm: Int16Array): Float32Array => {
    const out = new Float32Array(pcm.length);
    for (let index = 0; index < pcm.length; index += 1) {
        out[index] = pcm[index]! * FLOAT_OF_INT16;
    }
    return out;
};

interface PumpState {
    pausedAt: number | undefined;
    reconnecting: boolean;
}

// Back from a drop: the session is listening again.
const heardAgain = (state: PumpState, hooks: RunHooks): void => {
    if (state.reconnecting) {
        state.reconnecting = false;
        hooks.state("listening");
    }
};

// One reader item, into the listener and the transcript; answers false once the reader ended.
const take = (item: AudioItem, listener: Listener, hooks: RunHooks, state: PumpState): boolean => {
    switch (item.type) {
        case "start":
            hooks.state("listening", item.label);
            return true;
        case "pcm":
            heardAgain(state, hooks);
            listener.push(floats(item.pcm), item.wallMs);
            return true;
        case "tick":
            heardAgain(state, hooks);
            listener.tick(item.wallMs);
            return true;
        case "gap":
            heardAgain(state, hooks);
            hooks.append({ type: "gap", start: iso(item.fromMs), end: iso(item.toMs), reason: item.reason });
            return true;
        case "paused":
            state.pausedAt = item.wallMs;
            return true;
        case "resumed":
            hooks.append({ type: "gap", start: iso(state.pausedAt ?? item.wallMs), end: iso(item.wallMs), reason: "paused" });
            state.pausedAt = undefined;
            return true;
        case "reconnecting":
            state.reconnecting = true;
            hooks.state("reconnecting");
            return true;
        case "device-changed":
            hooks.append({ type: "note", at: new Date().toISOString(), text: `The computer is now playing through ${item.label}.` });
            return true;
        case "opus":
            return true;
        case "end": {
            const reason = STOP_OF_END[item.reason];
            if (reason !== undefined) {
                hooks.end(reason, item.message);
            }
            return false;
        }
    }
};

/** Reads the source into the listener until the reader ends; a reader that ends by itself ends the session. */
export const pumpSource = async (reader: AudioReader, listener: Listener, hooks: RunHooks): Promise<void> => {
    const state: PumpState = { pausedAt: undefined, reconnecting: false };
    for (;;) {
        const item = await reader.next();
        if (item === undefined || !take(item, listener, hooks, state)) {
            return;
        }
    }
};

/** Writes the device's own Opus packets into an Ogg file until the reader ends, closing it with a valid last page. */
export const recordSource = async (reader: AudioReader, path: string, comment: string): Promise<void> => {
    // Ogg carries the device's own 48 kHz packets: the rate and channels are the stream's, not asked for.
    const writer = formatWriter("ogg", 48_000, 1, comment);
    const file = await open(path, "w");
    try {
        for (let item = await reader.next(); item !== undefined && item.type !== "end"; item = await reader.next()) {
            const bytes = writer.item(item);
            if (bytes !== undefined && bytes.length > 0) {
                await file.write(bytes);
            }
        }
        const tail = writer.end();
        if (tail !== undefined) {
            await file.write(tail);
        }
    } finally {
        await file.close();
    }
};

/** The listener's segments and errors, as the session's hooks hear them. */
export const listenerHooks = (hooks: RunHooks) => ({
    onSegment: (segment: ListenedSegment): void => {
        const said: TranscriptSegment = { ...segment };
        if (said.final) {
            hooks.final(said);
            return;
        }
        hooks.partial(said);
    },
    onError: (error: ListenerError): void => {
        if (error.kind === "overrun") {
            hooks.append({ type: "gap", start: error.start, end: error.end, reason: "overrun" });
            return;
        }
        if (!error.recoverable) {
            hooks.end("error", error.message);
            return;
        }
        hooks.append({ type: "note", at: new Date().toISOString(), text: error.message });
    },
});

/** The session as a running one reads now: its state, label and how many final segments it has. Pure. */
export const runningSession = (session: ListeningSession, changes: Partial<Pick<ListeningSession, "state" | "label" | "segments">>): ListeningSession => ({
    ...session,
    ...opt("state", changes.state),
    ...opt("label", changes.label),
    ...opt("segments", changes.segments),
});
