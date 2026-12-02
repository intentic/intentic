import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { type Camera, parseCameraRef } from "@intentic/sandbox-contract/schemas/camera";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { DeviceCamera, DeviceCameraControl, DeviceCameraControlsSet } from "@intentic/sandbox-contract/schemas/device-camera";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { SensorHold } from "../remote/remote-access.js";
import { deviceListing, refusedWords, switchOffWords } from "./camera-listing.js";
import { type CameraItem, cameraSlot } from "./camera-reader.js";
import { type CameraReaderBy, type DeviceStream, openDeviceStream, readerActor, type StreamFormat, type StreamReader } from "./camera-stream.js";
import type { CameraRefusal, RemotedCamera } from "./remoted-camera.js";

/* THE SANDBOX'S EYES ON THE OWNER'S COMPUTERS (2026-12-02; schemas/camera.ts says what it offers). `cameras()` lists
   every computer's cameras where its agent can lend them, granted or not (camera-listing.ts); `open(ref, size)` hands
   back a reader of one, sharing the one device stream per camera and size among every reader (camera-stream.ts), each
   reader holding only the newest frame it has not taken (camera-reader.ts); `snapshot` takes one settled frame, the
   newest of a stream already running when there is one; `controls` and `setControls` read and change zoom, focus,
   exposure and the rest; `subscribe` hears streams open, change and close. What reads it: `host-camera` and the editor
   (camera.routes.ts), the `camera` tools (camera-tools.ts) and the watching sessions (watching.ts).

   The switch is the computer's to enforce (remoted refuses a call whose switch is off, and ends a stream whose switch
   goes off); the broker checks the card first only to say so at once, in the owner's words, without starting anything.
   Every snapshot and every change of a control is in the audit log (`device.camera.snapshot`, `…controls.set`), as each
   stream is (camera-stream.ts). Never a frame. */

// A stream's newest frame stands in for a snapshot while it is this fresh: the camera is already open and settled.
const FRESH_MS = 2_000;

export interface CameraOpenOptions extends StreamFormat {
    readonly by?: CameraReaderBy;
}

export interface CameraReader extends AsyncIterable<CameraItem> {
    readonly ref: string;
    // The next item; undefined once the end was read.
    readonly next: () => Promise<CameraItem | undefined>;
    // Stops reading; the last reader of a stream closes it at once.
    readonly close: () => void;
}

// Why a camera cannot be read, with the status a route answers it on.
export class CameraRefused extends Error {
    constructor(
        readonly status: 400 | 403 | 404 | 409 | 502 | 503,
        message: string,
    ) {
        super(message);
        this.name = "CameraRefused";
    }
}

export interface CameraStreamStatus {
    readonly ref: string;
    readonly key: string;
    readonly live: boolean;
    readonly readers: number;
    readonly since?: number;
    readonly conversations: readonly string[];
    readonly width?: number;
    readonly height?: number;
}

export interface CameraChange {
    readonly ref: string;
    readonly live: boolean;
    readonly readers: number;
}

export interface CameraSnapshot {
    readonly ref: string;
    readonly jpeg: Buffer;
    // When it was captured, at the computer (its wall clock); this daemon's clock when the computer did not say.
    readonly wallMs: number;
    // Taken off a stream already running here, rather than by opening the camera for it.
    readonly fromStream: boolean;
}

export interface SnapshotAsk {
    readonly width?: number;
    readonly height?: number;
    readonly quality?: number;
}

export interface CameraBroker {
    readonly cameras: () => Promise<Camera[]>;
    readonly open: (ref: string, options?: CameraOpenOptions) => Promise<CameraReader>;
    readonly snapshot: (ref: string, ask: SnapshotAsk, by: CameraReaderBy) => Promise<CameraSnapshot>;
    readonly controls: (ref: string) => Promise<DeviceCameraControl[]>;
    readonly setControls: (ref: string, set: DeviceCameraControlsSet["set"], by: CameraReaderBy) => Promise<DeviceCameraControl[]>;
    readonly subscribe: (listener: (change: CameraChange) => void) => () => void;
    readonly streams: () => CameraStreamStatus[];
}

export interface CameraBrokerDeps {
    // Every device connection that might lend its cameras: the hub's known ones and the device cards.
    readonly devices: () => Promise<readonly string[]>;
    // Whether the device's agent, as it last described itself, can lend its cameras: only those are listed.
    readonly advertises: (device: string) => boolean;
    // Offline, or an agent too old (remote-device.ts `cameraRefusal`).
    readonly refusal: (device: string) => string | undefined;
    // The card's `seeCamera`.
    readonly cardSees: (device: string) => Promise<boolean>;
    // remoted's own listing, asked only while its uplink is up; undefined otherwise or for no answer.
    readonly listed: (device: string) => Promise<DeviceCamera[] | undefined>;
    readonly hold: (device: string) => SensorHold;
    readonly remoted: (uplinkId: string) => RemotedCamera;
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

/** The key one device stream is shared under: the camera and the size asked. Pure. */
const streamKeyOf = (ref: string, format: Pick<StreamFormat, "width" | "height">): string =>
    format.width === undefined && format.height === undefined ? ref : `${ref}@${String(format.width ?? "")}x${String(format.height ?? "")}`;

interface BrokerState {
    readonly deps: CameraBrokerDeps;
    readonly now: () => number;
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly streams: Map<string, DeviceStream>;
    readonly listeners: Set<(change: CameraChange) => void>;
}

// Every stream of a ref, at any size, as the listing counts it.
const liveOf = (state: BrokerState, ref: string) => {
    const streams = [...state.streams.values()].filter((stream) => stream.ref === ref);
    return { live: streams.some((stream) => stream.live()), readers: streams.reduce((sum, stream) => sum + stream.readers(), 0) };
};

const notify = (state: BrokerState, ref: string): void => {
    const change: CameraChange = { ref, ...liveOf(state, ref) };
    for (const listener of state.listeners) {
        listener(change);
    }
};

const cameras = async (state: BrokerState): Promise<Camera[]> => {
    const devices = [...new Set(await state.deps.devices())].filter((device) => REF_DEVICE.test(device) && state.deps.advertises(device)).toSorted();
    const listed = await Promise.all(
        devices.map(async (device) => {
            const refusal = state.deps.refusal(device);
            const [sees, said] = await Promise.all([
                // allow(silent-catch): a card that cannot be read sees nothing, and the listing says the switch is off
                state.deps.cardSees(device).catch(() => false),
                // allow(silent-catch): remoted not answering is what the card's own listing is for, below
                refusal === undefined ? state.deps.listed(device).catch(() => undefined) : undefined,
            ]);
            return deviceListing({ device, refusal, sees, listed: said }, (ref) => liveOf(state, ref));
        }),
    );
    return listed.flat();
};

// Why `ref` cannot be read, from what is held of its device and card; nothing is asked of the computer.
const refusalOf = async (state: BrokerState, ref: string): Promise<{ readonly device: string; readonly camera: string }> => {
    const parsed = parseCameraRef(ref);
    if (parsed === undefined) {
        throw new CameraRefused(400, `"${ref}" is not a camera: name one as <device>:default or <device>:<camera id> (host-camera list lists them)`);
    }
    const known = await state.deps.devices();
    if (!known.includes(parsed.device)) {
        throw new CameraRefused(404, `no computer called "${parsed.device}" is connected to this sandbox`);
    }
    const refused = state.deps.refusal(parsed.device);
    if (refused !== undefined) {
        throw new CameraRefused(409, refused);
    }
    if (!(await state.deps.cardSees(parsed.device))) {
        throw new CameraRefused(403, switchOffWords(parsed.device));
    }
    return parsed;
};

// A refusal remoted answered, as the broker's: the switch in the owner's words, the rest in remoted's.
const refusedBy = (device: string, refused: CameraRefusal): CameraRefused => {
    switch (refused.status) {
        case 403:
            return new CameraRefused(403, refusedWords(device, refused));
        case 400:
            return new CameraRefused(400, refused.control === undefined ? refused.error : `the camera cannot take ${refused.control}: ${refused.error}`);
        case 404:
            return new CameraRefused(404, refused.error);
        case 409:
            return new CameraRefused(409, `another program on "${device}" holds the camera: ${refused.error}`);
        case 501:
            return new CameraRefused(409, `"${device}" cannot lend its cameras: ${refused.error}`);
        case 0:
        case 503:
            return new CameraRefused(503, refused.error);
        default:
            return new CameraRefused(502, refused.error);
    }
};

// One call on the device's remoted, holding it up for as long as the call takes.
const withRemoted = async <T>(state: BrokerState, device: string, call: (remoted: RemotedCamera) => Promise<T>): Promise<T> => {
    const hold = state.deps.hold(device);
    try {
        let uplinkId: string;
        try {
            uplinkId = await hold.up();
        } catch (error) {
            throw new CameraRefused(409, errorMessage(error));
        }
        return await call(state.deps.remoted(uplinkId));
    } finally {
        hold.release();
    }
};

const streamFor = (state: BrokerState, ref: string, parsed: { readonly device: string; readonly camera: string }, format: StreamFormat): DeviceStream => {
    const key = streamKeyOf(ref, format);
    const open = state.streams.get(key);
    if (open !== undefined) {
        return open;
    }
    const stream = openDeviceStream({ ref, key, ...parsed }, format, {
        hold: state.deps.hold(parsed.device),
        remoted: state.deps.remoted,
        wait: state.wait,
        now: state.now,
        audit: state.deps.audit,
        logger: state.deps.logger,
        refusedWords,
        changed: () => notify(state, ref),
        closed: () => {
            if (state.streams.get(key) === stream) {
                state.streams.delete(key);
            }
        },
    });
    state.streams.set(key, stream);
    return stream;
};

// Sizes past the contract's bounds are the caller's mistake, said before anything opens.
const formatOf = (options: CameraOpenOptions): StreamFormat => {
    const { width, height, fps, quality } = options;
    if ((width !== undefined && (width < 16 || width > 7680)) || (height !== undefined && (height < 16 || height > 4320))) {
        throw new CameraRefused(400, "a size is 16 to 7680 pixels wide and 16 to 4320 high");
    }
    if (fps !== undefined && !(fps > 0 && fps <= 120)) {
        throw new CameraRefused(400, "fps is above 0 and at most 120");
    }
    if (quality !== undefined && !(quality >= 1 && quality <= 100)) {
        throw new CameraRefused(400, "quality is 1 to 100");
    }
    return { ...opt("width", width), ...opt("height", height), ...opt("fps", fps), ...opt("quality", quality) };
};

const open = async (state: BrokerState, ref: string, options: CameraOpenOptions): Promise<CameraReader> => {
    const format = formatOf(options);
    const parsed = await refusalOf(state, ref);
    const slot = cameraSlot();
    const member: StreamReader = { slot, by: options.by ?? { label: "the sandbox" } };
    const stream = streamFor(state, ref, parsed, format);
    stream.add(member);
    const close = (): void => stream.remove(member);
    return {
        ref,
        next: slot.next,
        close,
        [Symbol.asyncIterator]: () => ({
            next: async () => {
                const item = await slot.next();
                return item === undefined ? { done: true, value: undefined } : { done: false, value: item };
            },
            return: async () => {
                close();
                return { done: true, value: undefined };
            },
        }),
    };
};

// A stream of the ref already running here at the size asked (any, when none was), with a frame fresh enough to stand in.
const freshFrame = (state: BrokerState, ref: string, ask: SnapshotAsk): { readonly jpeg: Uint8Array; readonly wallMs: number } | undefined => {
    const sized = ask.width !== undefined || ask.height !== undefined;
    const key = streamKeyOf(ref, ask);
    for (const stream of state.streams.values()) {
        const newest = stream.newest();
        if (stream.ref === ref && (!sized || stream.key === key) && newest !== undefined && state.now() - newest.receivedAt <= FRESH_MS) {
            return newest.frame;
        }
    }
    return undefined;
};

const snapshot = async (state: BrokerState, ref: string, ask: SnapshotAsk, by: CameraReaderBy): Promise<CameraSnapshot> => {
    formatOf(ask);
    const parsed = await refusalOf(state, ref);
    const running = freshFrame(state, ref, ask);
    const taken: CameraSnapshot =
        running === undefined
            ? await withRemoted(state, parsed.device, async (remoted) => {
                  const answer = await remoted.snapshot({ camera: parsed.camera, ...ask });
                  if (!answer.ok) {
                      throw refusedBy(parsed.device, answer);
                  }
                  return { ref, jpeg: answer.jpeg, wallMs: answer.wallMs ?? state.now(), fromStream: false };
              })
            : { ref, jpeg: Buffer.from(running.jpeg), wallMs: running.wallMs, fromStream: true };
    state.deps.audit({
        actor: readerActor(by),
        action: "device.camera.snapshot",
        target: ref,
        details: { camera: ref, bytes: taken.jpeg.length, fromStream: taken.fromStream, ...opt("width", ask.width), ...opt("height", ask.height) },
    });
    return taken;
};

const controls = async (state: BrokerState, ref: string): Promise<DeviceCameraControl[]> => {
    const parsed = await refusalOf(state, ref);
    return withRemoted(state, parsed.device, async (remoted) => {
        const answer = await remoted.controls(parsed.camera);
        if (!answer.ok) {
            throw refusedBy(parsed.device, answer);
        }
        return answer.controls;
    });
};

const setControls = async (state: BrokerState, ref: string, set: DeviceCameraControlsSet["set"], by: CameraReaderBy): Promise<DeviceCameraControl[]> => {
    if (Object.keys(set).length === 0) {
        throw new CameraRefused(400, "name at least one control to set");
    }
    const parsed = await refusalOf(state, ref);
    const answer = await withRemoted(state, parsed.device, (remoted) => remoted.setControls(parsed.camera, set));
    state.deps.audit({
        actor: readerActor(by),
        action: "device.camera.controls.set",
        target: ref,
        details: { camera: ref, set: { ...set }, outcome: answer.ok ? "done" : "refused", ...opt("reason", answer.ok ? undefined : answer.error) },
    });
    if (!answer.ok) {
        throw refusedBy(parsed.device, answer);
    }
    return answer.controls;
};

export const createCameraBroker = (deps: CameraBrokerDeps): CameraBroker => {
    const state: BrokerState = { deps, now: deps.now ?? Date.now, wait: deps.wait ?? realWait, streams: new Map(), listeners: new Set() };
    return {
        cameras: () => cameras(state),
        open: (ref, options = {}) => open(state, ref, options),
        snapshot: (ref, ask, by) => snapshot(state, ref, ask, by),
        controls: (ref) => controls(state, ref),
        setControls: (ref, set, by) => setControls(state, ref, set, by),
        subscribe: (listener) => {
            state.listeners.add(listener);
            return () => state.listeners.delete(listener);
        },
        streams: () =>
            [...state.streams.values()].map((stream) => {
                const heard = stream.heard();
                return {
                    ref: stream.ref,
                    key: stream.key,
                    live: stream.live(),
                    readers: stream.readers(),
                    ...opt("since", stream.since()),
                    conversations: stream.conversations(),
                    ...opt("width", heard?.width),
                    ...opt("height", heard?.height),
                };
            }),
    };
};
