import {
    DEVICE_AUDIO_CONTENT_TYPE,
    DEVICE_AUDIO_SOURCES_PATH,
    DEVICE_AUDIO_STREAM_PATH,
    type DeviceAudioSource,
    DeviceAudioRefusalSchema,
    DeviceAudioSourceSchema,
} from "@intentic/sandbox-contract/schemas/device-audio";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { opt } from "../../opt.js";
import { askSocket, openFrameStream, refusalWords } from "../remote/remoted-socket.js";
import { type DeviceAudioFrame, deviceAudioFrames } from "./device-audio-frames.js";

// remoted's audio routes (schemas/device-audio.ts), asked on the socket netd serves for a connected device.

// How long remoted gets to answer the listing.
const SOURCES_MS = 5_000;

export interface StreamAsk {
    readonly source: string;
    readonly channels?: 1 | 2;
    // Aborting ends the request, which closes capture on the computer.
    readonly signal: AbortSignal;
}

// status 0: no answer at all (no uplink, nothing in time). `switch` names the card switch a 403 is for.
export interface StreamRefused {
    readonly ok: false;
    readonly status: number;
    readonly error: string;
    readonly switch?: "hearOutput" | "hearMic";
}

export type StreamOpened = { readonly ok: true; readonly frames: AsyncGenerator<DeviceAudioFrame, void, undefined> } | StreamRefused;

export interface RemotedAudio {
    // remoted's listing, each source it names that this daemon can read; undefined for no answer.
    readonly sources: () => Promise<DeviceAudioSource[] | undefined>;
    readonly stream: (ask: StreamAsk) => Promise<StreamOpened>;
}

// Each source read alone, unknown fields dropped, so one this daemon cannot read (a newer kind) costs only itself.
const ListingSchema = z.object({ sources: z.array(z.unknown()) });

/** The listing's sources this daemon reads. Pure. */
const sourcesOf = (body: string): DeviceAudioSource[] | undefined =>
    parseJsonWith(body, ListingSchema)?.sources.flatMap((source) => {
        const read = DeviceAudioSourceSchema.safeParse(source);
        return read.success ? [read.data] : [];
    });

/** `GET /audio/stream`'s path for an ask. Pure. remoted reads each value as given, with no percent-decoding (its
 * `http::param`), so `app%3A4120` would be no such source: only what the contract's own patterns never contain is escaped. */
const streamPath = (ask: Omit<StreamAsk, "signal">): string =>
    `${DEVICE_AUDIO_STREAM_PATH}?source=${encodeURIComponent(ask.source).replaceAll("%3A", ":")}${ask.channels === undefined ? "" : `&channels=${String(ask.channels)}`}`;

// A refusal: remoted's words, and the switch it names.
const refusalOf = (status: number, body: string): StreamRefused => {
    const said = parseJsonWith(body, DeviceAudioRefusalSchema.strip());
    return { ok: false, status, error: refusalWords(status, body, said?.error), ...opt("switch", said?.switch) };
};

export const remotedAudio = (socket: string, options: { readonly stallMs?: number } = {}): RemotedAudio => ({
    sources: async () => {
        const answer = await askSocket(socket, { path: DEVICE_AUDIO_SOURCES_PATH, timeoutMs: SOURCES_MS });
        return answer instanceof Error || answer.status !== 200 ? undefined : sourcesOf(answer.body.toString("utf8"));
    },
    stream: (ask) =>
        openFrameStream(socket, { path: streamPath(ask), accept: DEVICE_AUDIO_CONTENT_TYPE, signal: ask.signal, stallMs: options.stallMs, read: deviceAudioFrames, refusal: refusalOf }),
});
