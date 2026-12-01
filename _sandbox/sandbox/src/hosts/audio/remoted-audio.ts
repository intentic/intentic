import { request } from "node:http";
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
import { CUT, type DeviceAudioFrame, deviceAudioFrames } from "./device-audio-frames.js";

/* remoted's audio routes (schemas/device-audio.ts), asked on the socket netd serves for a connected device like its
   control routes (remote/remoted-control.ts): no token, since netd serves that socket to the daemon alone. netd splices
   each connection down the uplink byte for byte, with no deadline of its own, so a stream lasts as long as both ends
   keep it; the only clock on it is here: a stream that says nothing for STALL_MS while not paused is dead (remoted sends
   a tick at least every second), and is cut. */

// How long remoted gets to answer the listing, and to open capture and send the stream's head.
const SOURCES_MS = 5_000;
const OPEN_MS = 10_000;
// Ticks come at most a second apart: five seconds of nothing, not paused, is a stream that went.
const STALL_MS = 5_000;
// The most of a refusal's body read.
const REFUSAL_BYTES = 16 * 1024;

export interface StreamAsk {
    readonly source: string;
    readonly channels?: 1 | 2;
    // Process ids left out of what the computer plays.
    readonly exclude?: readonly number[];
    // Aborting ends the request, which closes capture on the computer.
    readonly signal: AbortSignal;
}

export type StreamOpened =
    | { readonly ok: true; readonly frames: AsyncGenerator<DeviceAudioFrame, void, undefined> }
    // status 0: no answer at all (no uplink, nothing past OPEN_MS). `switch` names the card switch a 403 is for.
    | { readonly ok: false; readonly status: number; readonly error: string; readonly switch?: "hearOutput" | "hearMic" };

export interface RemotedAudio {
    // remoted's listing, each source it names that this daemon can read; undefined for no answer.
    readonly sources: () => Promise<DeviceAudioSource[] | undefined>;
    readonly stream: (ask: StreamAsk) => Promise<StreamOpened>;
}

// Each source read alone, unknown fields dropped, so one this daemon cannot read (a newer kind) costs only itself.
const ListingSchema = z.object({ sources: z.array(z.unknown()) });

/** The listing's sources this daemon reads. Pure. */
export const sourcesOf = (body: string): DeviceAudioSource[] | undefined =>
    parseJsonWith(body, ListingSchema)?.sources.flatMap((source) => {
        const read = DeviceAudioSourceSchema.safeParse(source);
        return read.success ? [read.data] : [];
    });

/** `GET /audio/stream`'s path for an ask, its values written as the contract writes them (`app:4120`, `11,12`). Pure.
 * remoted reads each value as given, with no percent-decoding (its `http::param`), so `app%3A4120` would be no such
 * source: only what the contract's own patterns never contain is escaped. */
export const streamPath = (ask: Omit<StreamAsk, "signal">): string => {
    const query = [`source=${encodeURIComponent(ask.source).replaceAll("%3A", ":")}`];
    if (ask.channels !== undefined) {
        query.push(`channels=${String(ask.channels)}`);
    }
    if (ask.exclude !== undefined && ask.exclude.length > 0) {
        query.push(`exclude=${ask.exclude.map((pid) => String(Math.trunc(pid))).join(",")}`);
    }
    return `${DEVICE_AUDIO_STREAM_PATH}?${query.join("&")}`;
};

// A refusal's words: remoted's `error` and the switch it names, else the body as it came, else the status.
const refusalOf = (status: number, body: string): Extract<StreamOpened, { ok: false }> => {
    const said = parseJsonWith(body, DeviceAudioRefusalSchema.strip());
    const error = said?.error ?? (body.trim() === "" ? `the device answered ${status}` : body.trim().slice(0, 300));
    return { ok: false, status, error, ...opt("switch", said?.switch) };
};

const listing = (socket: string): Promise<DeviceAudioSource[] | undefined> =>
    new Promise((resolve) => {
        const asked = request({ socketPath: socket, method: "GET", path: DEVICE_AUDIO_SOURCES_PATH, timeout: SOURCES_MS, headers: { host: "remoted" } }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => resolve(response.statusCode === 200 ? sourcesOf(Buffer.concat(chunks).toString("utf8")) : undefined));
            response.on("error", () => resolve(undefined));
        });
        asked.on("timeout", () => asked.destroy());
        asked.on("error", () => resolve(undefined));
        asked.end();
    });

// A stream's stall clock: `reset` on every frame, `stop` while paused and once it ends.
interface Watchdog {
    readonly reset: () => void;
    readonly stop: () => void;
}

// The frames of a body that may go quiet: a watchdog cut while not paused (`paused` events stop it, `resumed` starts it
// again), and the request ended once the reader stops for any reason.
async function* watched(
    body: AsyncIterable<Uint8Array>,
    destroy: () => void,
    arm: (onStall: () => void) => Watchdog,
): AsyncGenerator<DeviceAudioFrame, void, undefined> {
    let stalled = false;
    const watchdog = arm(() => {
        stalled = true;
        destroy();
    });
    try {
        for await (const frame of deviceAudioFrames(body)) {
            if (frame.type === "event" && frame.event.kind === "paused") {
                watchdog.stop();
            } else {
                watchdog.reset();
            }
            yield stalled && frame.type === "end" ? CUT : frame;
            if (frame.type === "end") {
                return;
            }
        }
    } finally {
        watchdog.stop();
        destroy();
    }
}

// A watchdog on real timers.
const realWatchdog =
    (ms: number) =>
    (onStall: () => void): Watchdog => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const reset = (): void => {
            clearTimeout(timer);
            timer = setTimeout(onStall, ms);
            timer.unref?.();
        };
        reset();
        return { reset, stop: () => clearTimeout(timer) };
    };

const opening = (socket: string, ask: StreamAsk, stallMs: number): Promise<StreamOpened> =>
    new Promise((resolve) => {
        if (ask.signal.aborted) {
            resolve({ ok: false, status: 0, error: "the stream was closed before it opened" });
            return;
        }
        const asked = request({ socketPath: socket, method: "GET", path: streamPath(ask), timeout: OPEN_MS, headers: { host: "remoted", accept: DEVICE_AUDIO_CONTENT_TYPE } });
        const onAbort = (): void => {
            asked.destroy();
        };
        ask.signal.addEventListener("abort", onAbort, { once: true });
        asked.on("response", (response) => {
            // The head came: from here the stall watchdog is the only clock.
            asked.setTimeout(0);
            if (response.statusCode !== 200) {
                const chunks: Buffer[] = [];
                let size = 0;
                response.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size <= REFUSAL_BYTES) {
                        chunks.push(chunk);
                    }
                });
                response.on("end", () => resolve(refusalOf(response.statusCode ?? 0, Buffer.concat(chunks).toString("utf8"))));
                response.on("error", () => resolve(refusalOf(response.statusCode ?? 0, "")));
                return;
            }
            const destroy = (): void => {
                ask.signal.removeEventListener("abort", onAbort);
                asked.destroy();
            };
            resolve({ ok: true, frames: watched(response, destroy, realWatchdog(stallMs)) });
        });
        asked.on("timeout", () => asked.destroy());
        asked.on("error", (error) => {
            ask.signal.removeEventListener("abort", onAbort);
            resolve({ ok: false, status: 0, error: ask.signal.aborted ? "the stream was closed before it opened" : `the device's remoted did not answer: ${error.message}` });
        });
        asked.end();
    });

export const remotedAudio = (socket: string, options: { readonly stallMs?: number } = {}): RemotedAudio => ({
    sources: () => listing(socket),
    stream: (ask) => opening(socket, ask, options.stallMs ?? STALL_MS),
});
