import { request } from "node:http";
import {
    DEVICE_CAMERA_CAPTURED_HEADER,
    DEVICE_CAMERA_CONTENT_TYPE,
    DEVICE_CAMERA_CONTROLS_PATH,
    DEVICE_CAMERA_LIST_PATH,
    DEVICE_CAMERA_SNAPSHOT_PATH,
    DEVICE_CAMERA_STREAM_PATH,
    type DeviceCamera,
    type DeviceCameraControl,
    DeviceCameraControlSchema,
    type DeviceCameraControlsSet,
    DeviceCameraRefusalSchema,
    DeviceCameraSchema,
} from "@intentic/sandbox-contract/schemas/device-camera";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { opt } from "../../opt.js";
import { CUT, type DeviceCameraFrame, deviceCameraFrames } from "./device-camera-frames.js";

/* remoted's camera routes (schemas/device-camera.ts), asked on the socket netd serves for a connected device like its
   audio routes (hosts/audio/remoted-audio.ts): no token, since netd serves that socket to the daemon alone. netd
   splices each connection down the uplink byte for byte with no deadline of its own, so a stream lasts as long as both
   ends keep it; the only clock on it is here: a stream that says nothing for STALL_MS while not paused is dead (remoted
   sends a tick at least every second with no frame), and is cut. */

// How long remoted gets to answer the listing and the controls, to settle and send a snapshot, and to open capture and
// send the stream's head.
const LIST_MS = 5_000;
const CONTROLS_MS = 10_000;
const SNAPSHOT_MS = 15_000;
const OPEN_MS = 10_000;
// Ticks come at most a second apart: five seconds of nothing, not paused, is a stream that went.
const STALL_MS = 5_000;
// The most of a refusal's or a JSON answer's body read; a snapshot's is the frame bound.
const REFUSAL_BYTES = 16 * 1024;
const JSON_BYTES = 1024 * 1024;
const SNAPSHOT_BYTES = 8 * 1024 * 1024;

// What a stream or a snapshot asks for; each left out is the camera's own default format.
export interface CameraSize {
    readonly width?: number;
    readonly height?: number;
}

export interface StreamAsk extends CameraSize {
    readonly camera: string;
    readonly fps?: number;
    readonly quality?: number;
    // Aborting ends the request, which closes capture on the computer once nothing else reads it.
    readonly signal: AbortSignal;
}

export interface SnapshotAsk extends CameraSize {
    readonly camera: string;
    readonly quality?: number;
}

// A refusal: status 0 for no answer at all (no uplink, nothing in time). `switch` names the card switch a 403 is for,
// `control` the control a 400 could not take.
export interface CameraRefusal {
    readonly ok: false;
    readonly status: number;
    readonly error: string;
    readonly switch?: "seeCamera";
    readonly control?: string;
}

export type StreamOpened = { readonly ok: true; readonly frames: AsyncGenerator<DeviceCameraFrame, void, undefined> } | CameraRefusal;

// One settled frame and its capture time at the computer, both clocks as the header gave them (absent when it did not).
export type SnapshotTaken = { readonly ok: true; readonly jpeg: Buffer; readonly monoNs?: bigint; readonly wallMs?: number } | CameraRefusal;

export type ControlsAnswered = { readonly ok: true; readonly controls: DeviceCameraControl[] } | CameraRefusal;

export interface RemotedCamera {
    // remoted's listing, each camera it names that this daemon can read; undefined for no answer.
    readonly list: () => Promise<DeviceCamera[] | undefined>;
    readonly stream: (ask: StreamAsk) => Promise<StreamOpened>;
    readonly snapshot: (ask: SnapshotAsk) => Promise<SnapshotTaken>;
    readonly controls: (camera: string) => Promise<ControlsAnswered>;
    readonly setControls: (camera: string, set: DeviceCameraControlsSet["set"]) => Promise<ControlsAnswered>;
}

// Each entry read alone, unknown fields dropped, so one this daemon cannot read (a newer kind) costs only itself.
const ListingSchema = z.object({ cameras: z.array(z.unknown()) });
const ControlsSchema = z.object({ controls: z.array(z.unknown()) });

const eachOf = <T>(items: readonly unknown[], schema: z.ZodType<T>): T[] =>
    items.flatMap((item) => {
        const read = schema.safeParse(item);
        return read.success ? [read.data] : [];
    });

/** The listing's cameras this daemon reads. Pure. */
const camerasOf = (body: string): DeviceCamera[] | undefined => {
    const listed = parseJsonWith(body, ListingSchema)?.cameras;
    return listed === undefined ? undefined : eachOf(listed, DeviceCameraSchema);
};

/** A controls answer's controls this daemon reads. Pure. */
const controlsOf = (body: string): DeviceCameraControl[] | undefined => {
    const listed = parseJsonWith(body, ControlsSchema)?.controls;
    return listed === undefined ? undefined : eachOf(listed, DeviceCameraControlSchema);
};

/** The `?camera=…&width=…` a route is asked with, its values as the contract writes them. Pure. remoted reads each
 * value as given, with no percent-decoding, and a camera id is the contract's `[a-z0-9-]`, so nothing needs escaping;
 * a size or a quality is written whole, an fps with its fraction (a 7.5 fps camera format). */
const queryOf = (camera: string, ask: CameraSize & { readonly quality?: number; readonly fps?: number } = {}): string => {
    const whole = { width: ask.width, height: ask.height, quality: ask.quality };
    const numbers = Object.entries(whole).flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${String(Math.trunc(value))}`]));
    return [`camera=${encodeURIComponent(camera)}`, ...numbers, ...(ask.fps === undefined ? [] : [`fps=${String(ask.fps)}`])].join("&");
};

/** `GET /camera/stream`'s path for an ask. Pure. */
const streamPath = (ask: Omit<StreamAsk, "signal">): string => `${DEVICE_CAMERA_STREAM_PATH}?${queryOf(ask.camera, ask)}`;

/** A snapshot's capture time, `<monoNs> <wallMs>`; undefined for a header that is not one. Pure. */
const capturedOf = (header: string | undefined): { readonly monoNs: bigint; readonly wallMs: number } | undefined => {
    const match = /^([0-9]{1,20}) ([0-9]+(?:\.[0-9]+)?)$/u.exec(header?.trim() ?? "");
    return match?.[1] === undefined || match[2] === undefined ? undefined : { monoNs: BigInt(match[1]), wallMs: Number(match[2]) };
};

// A refusal's words: remoted's `error` and the switch or control it names, else the body as it came, else the status.
const refusalOf = (status: number, body: string): CameraRefusal => {
    const said = parseJsonWith(body, DeviceCameraRefusalSchema.strip());
    const error = said?.error ?? (body.trim() === "" ? `the device answered ${status}` : body.trim().slice(0, 300));
    return { ok: false, status, error, ...opt("switch", said?.switch), ...opt("control", said?.control) };
};

const noAnswer = (error: Error): CameraRefusal => ({ ok: false, status: 0, error: `the device's remoted did not answer: ${error.message}` });

interface Asked {
    readonly status: number;
    readonly body: Buffer;
    readonly header: (name: string) => string | undefined;
}

// One whole request on the socket, its body read up to `limit` bytes (a longer one is a failure, not a truncation).
const asking = (socket: string, options: { readonly method: "GET" | "POST"; readonly path: string; readonly timeoutMs: number; readonly limit: number; readonly body?: string }): Promise<Asked | Error> =>
    new Promise((resolve) => {
        const headers =
            options.body === undefined
                ? { host: "remoted" }
                : { host: "remoted", "content-type": "application/json", "content-length": String(Buffer.byteLength(options.body)) };
        const asked = request({ socketPath: socket, method: options.method, path: options.path, timeout: options.timeoutMs, headers }, (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > options.limit) {
                    asked.destroy(new Error(`the answer ran past ${String(options.limit)} bytes`));
                    return;
                }
                chunks.push(chunk);
            });
            response.on("end", () => {
                const header = (name: string): string | undefined => {
                    const value = response.headers[name];
                    return Array.isArray(value) ? value[0] : value;
                };
                resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks), header });
            });
            response.on("error", (error) => resolve(error));
        });
        asked.on("timeout", () => asked.destroy(new Error("it did not answer in time")));
        asked.on("error", (error) => resolve(error));
        asked.end(options.body);
    });

const listing = async (socket: string): Promise<DeviceCamera[] | undefined> => {
    const answer = await asking(socket, { method: "GET", path: DEVICE_CAMERA_LIST_PATH, timeoutMs: LIST_MS, limit: JSON_BYTES });
    return answer instanceof Error || answer.status !== 200 ? undefined : camerasOf(answer.body.toString("utf8"));
};

const snapshotOf = async (socket: string, ask: SnapshotAsk): Promise<SnapshotTaken> => {
    const path = `${DEVICE_CAMERA_SNAPSHOT_PATH}?${queryOf(ask.camera, ask)}`;
    const answer = await asking(socket, { method: "GET", path, timeoutMs: SNAPSHOT_MS, limit: SNAPSHOT_BYTES });
    if (answer instanceof Error) {
        return noAnswer(answer);
    }
    if (answer.status !== 200) {
        return refusalOf(answer.status, answer.body.subarray(0, REFUSAL_BYTES).toString("utf8"));
    }
    if (answer.body.length < 4) {
        return { ok: false, status: 502, error: "the device answered a snapshot with no picture" };
    }
    const captured = capturedOf(answer.header(DEVICE_CAMERA_CAPTURED_HEADER));
    return { ok: true, jpeg: answer.body, ...opt("monoNs", captured?.monoNs), ...opt("wallMs", captured?.wallMs) };
};

const controlsAnswer = (answer: Asked | Error): ControlsAnswered => {
    if (answer instanceof Error) {
        return noAnswer(answer);
    }
    const text = answer.body.toString("utf8");
    if (answer.status !== 200) {
        return refusalOf(answer.status, text.slice(0, REFUSAL_BYTES));
    }
    const controls = controlsOf(text);
    return controls === undefined ? { ok: false, status: 502, error: "the device's controls answer is not one this sandbox reads" } : { ok: true, controls };
};

// A stream's stall clock: `reset` on every frame, `stop` while paused and once it ends.
interface Watchdog {
    readonly reset: () => void;
    readonly stop: () => void;
}

// The frames of a body that may go quiet: a watchdog cut while not paused (`paused` events stop it, anything after starts
// it again), and the request ended once the reader stops for any reason.
async function* watched(
    body: AsyncIterable<Uint8Array>,
    destroy: () => void,
    arm: (onStall: () => void) => Watchdog,
): AsyncGenerator<DeviceCameraFrame, void, undefined> {
    let stalled = false;
    const watchdog = arm(() => {
        stalled = true;
        destroy();
    });
    try {
        for await (const frame of deviceCameraFrames(body)) {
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

const closedBeforeOpen: CameraRefusal = { ok: false, status: 0, error: "the stream was closed before it opened" };

const opening = (socket: string, ask: StreamAsk, stallMs: number): Promise<StreamOpened> =>
    new Promise((resolve) => {
        if (ask.signal.aborted) {
            resolve(closedBeforeOpen);
            return;
        }
        const asked = request({ socketPath: socket, method: "GET", path: streamPath(ask), timeout: OPEN_MS, headers: { host: "remoted", accept: DEVICE_CAMERA_CONTENT_TYPE } });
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
            resolve(ask.signal.aborted ? closedBeforeOpen : noAnswer(error));
        });
        asked.end();
    });

export const remotedCamera = (socket: string, options: { readonly stallMs?: number } = {}): RemotedCamera => ({
    list: () => listing(socket),
    stream: (ask) => opening(socket, ask, options.stallMs ?? STALL_MS),
    snapshot: (ask) => snapshotOf(socket, ask),
    controls: async (camera) =>
        controlsAnswer(await asking(socket, { method: "GET", path: `${DEVICE_CAMERA_CONTROLS_PATH}?${queryOf(camera)}`, timeoutMs: CONTROLS_MS, limit: JSON_BYTES })),
    setControls: async (camera, set) =>
        controlsAnswer(
            await asking(socket, {
                method: "POST",
                path: `${DEVICE_CAMERA_CONTROLS_PATH}?${queryOf(camera)}`,
                timeoutMs: CONTROLS_MS,
                limit: JSON_BYTES,
                body: JSON.stringify({ set } satisfies DeviceCameraControlsSet),
            }),
        ),
});
