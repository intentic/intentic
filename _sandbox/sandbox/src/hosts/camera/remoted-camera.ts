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
import { askSocket, noAnswer, openFrameStream, REFUSAL_BYTES, refusalWords, type SocketAnswer } from "../remote/remoted-socket.js";
import { type DeviceCameraFrame, deviceCameraFrames } from "./device-camera-frames.js";

// remoted's camera routes (schemas/device-camera.ts), asked on the socket netd serves for a connected device.

// How long remoted gets to answer the listing and the controls, and to settle and send a snapshot.
const LIST_MS = 5_000;
const CONTROLS_MS = 10_000;
const SNAPSHOT_MS = 15_000;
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

// One settled frame and its capture time at the computer (absent when the header did not say).
export type SnapshotTaken = { readonly ok: true; readonly jpeg: Buffer; readonly wallMs?: number } | CameraRefusal;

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

/** A snapshot's capture time on the computer's wall clock, from `<monoNs> <wallMs>`; undefined for a header that is not one. Pure. */
const capturedMs = (header: string | undefined): number | undefined => {
    const wallMs = /^[0-9]{1,20} ([0-9]+(?:\.[0-9]+)?)$/u.exec(header?.trim() ?? "")?.[1];
    return wallMs === undefined ? undefined : Number(wallMs);
};

// A refusal: remoted's words, and the switch or control it names.
const refusalOf = (status: number, body: string): CameraRefusal => {
    const said = parseJsonWith(body, DeviceCameraRefusalSchema.strip());
    return { ok: false, status, error: refusalWords(status, body, said?.error), ...opt("switch", said?.switch), ...opt("control", said?.control) };
};

const refusedAnswer = (answer: SocketAnswer): CameraRefusal => refusalOf(answer.status, answer.body.subarray(0, REFUSAL_BYTES).toString("utf8"));

const listing = async (socket: string): Promise<DeviceCamera[] | undefined> => {
    const answer = await askSocket(socket, { path: DEVICE_CAMERA_LIST_PATH, timeoutMs: LIST_MS });
    return answer instanceof Error || answer.status !== 200 ? undefined : camerasOf(answer.body.toString("utf8"));
};

const snapshotOf = async (socket: string, ask: SnapshotAsk): Promise<SnapshotTaken> => {
    const answer = await askSocket(socket, { path: `${DEVICE_CAMERA_SNAPSHOT_PATH}?${queryOf(ask.camera, ask)}`, timeoutMs: SNAPSHOT_MS, limit: SNAPSHOT_BYTES });
    if (answer instanceof Error) {
        return noAnswer(answer);
    }
    if (answer.status !== 200) {
        return refusedAnswer(answer);
    }
    if (answer.body.length < 4) {
        return { ok: false, status: 502, error: "the device answered a snapshot with no picture" };
    }
    return { ok: true, jpeg: answer.body, ...opt("wallMs", capturedMs(answer.header(DEVICE_CAMERA_CAPTURED_HEADER))) };
};

const controlsAnswer = (answer: SocketAnswer | Error): ControlsAnswered => {
    if (answer instanceof Error) {
        return noAnswer(answer);
    }
    if (answer.status !== 200) {
        return refusedAnswer(answer);
    }
    const controls = controlsOf(answer.body.toString("utf8"));
    return controls === undefined ? { ok: false, status: 502, error: "the device's controls answer is not one this sandbox reads" } : { ok: true, controls };
};

export const remotedCamera = (socket: string, options: { readonly stallMs?: number } = {}): RemotedCamera => {
    const controlsPath = (camera: string): string => `${DEVICE_CAMERA_CONTROLS_PATH}?${queryOf(camera)}`;
    return {
        list: () => listing(socket),
        stream: (ask) =>
            openFrameStream(socket, {
                path: `${DEVICE_CAMERA_STREAM_PATH}?${queryOf(ask.camera, ask)}`,
                accept: DEVICE_CAMERA_CONTENT_TYPE,
                signal: ask.signal,
                stallMs: options.stallMs,
                read: deviceCameraFrames,
                refusal: refusalOf,
            }),
        snapshot: (ask) => snapshotOf(socket, ask),
        controls: async (camera) => controlsAnswer(await askSocket(socket, { path: controlsPath(camera), timeoutMs: CONTROLS_MS })),
        setControls: async (camera, set) =>
            controlsAnswer(await askSocket(socket, { method: "POST", path: controlsPath(camera), timeoutMs: CONTROLS_MS, body: { set } satisfies DeviceCameraControlsSet })),
    };
};
