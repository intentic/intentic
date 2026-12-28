import { DEVICE_CAMERA_TEST_VECTOR, type DeviceCamera, type DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { MARKERS, monoAt } from "../remote/device-frames.testing.js";
import { scriptedStreams, sensorSeams } from "../remote/sensor-stream.testing.js";
import { createCameraBroker } from "./camera-broker.js";
import type { DeviceCameraFrame } from "./device-camera-frames.js";
import type { CameraRefusal, SnapshotTaken, StreamAsk } from "./remoted-camera.js";

// The camera broker over a scripted remoted (remote/sensor-stream.testing.ts), its snapshots and controls scripted too.
// Not part of the build.

export const HELLO: DeviceCameraFrame = { type: "hello", hello: DEVICE_CAMERA_TEST_VECTOR.hello };

// The nth frame, `ms` after the hello's clock reading, its picture the vector's markers with `seq` after them.
export const frameAt = (seq: number, ms: number = seq * 33): DeviceCameraFrame => ({ type: "frame", seq, monoNs: monoAt(ms), jpeg: Uint8Array.from([...MARKERS, seq & 0xff]) });

export const ZOOM: DeviceCameraControl = { id: "zoom", label: "Zoom", type: "range", min: 100, max: 500, step: 10, default: 100, value: 100, autoCapable: false, auto: false };
export const FOCUS: DeviceCameraControl = { id: "focus", label: "Focus (absolute)", type: "range", min: 0, max: 255, step: 5, default: 0, value: 30, autoCapable: true, auto: true };

/** Controls as a camera answers them once `set` was applied. */
export const controlsAfter = (controls: readonly DeviceCameraControl[], set: Readonly<Record<string, number | "auto">>): DeviceCameraControl[] =>
    controls.map((control) => {
        const value = set[control.id];
        return value === undefined ? control : value === "auto" ? { ...control, auto: true } : { ...control, value, auto: false };
    });

export const brokerHarness = (
    options: {
        readonly devices?: readonly string[];
        readonly advertises?: (device: string) => boolean;
        readonly refusal?: (device: string) => string | undefined;
        readonly sees?: boolean;
    } = {},
) => {
    const streams = scriptedStreams<StreamAsk, DeviceCameraFrame, CameraRefusal>();
    const seams = sensorSeams();
    const snapshots: SnapshotTaken[] = [];
    let listing: DeviceCamera[] | undefined;
    let setRefusal: CameraRefusal | undefined;
    const list = async (): Promise<DeviceCamera[] | undefined> => listing;
    const broker = createCameraBroker({
        ...seams.deps,
        devices: async () => options.devices ?? ["rog"],
        advertises: options.advertises ?? (() => true),
        refusal: options.refusal ?? (() => undefined),
        cardSees: async () => options.sees ?? true,
        listed: list,
        remoted: () => ({
            list,
            stream: streams.stream,
            snapshot: async () => snapshots.shift() ?? { ok: false, status: 503, error: "no snapshot scripted" },
            controls: async () => ({ ok: true, controls: [ZOOM, FOCUS] }),
            setControls: async (_camera, set) => setRefusal ?? { ok: true, controls: controlsAfter([ZOOM, FOCUS], set) },
        }),
    });
    return {
        broker,
        remoted: {
            ...streams,
            list: (cameras: DeviceCamera[] | undefined) => {
                listing = cameras;
            },
            snapshotNext: (taken: SnapshotTaken) => snapshots.push(taken),
            refuseSet: (refusal: CameraRefusal) => {
                setRefusal = refusal;
            },
        },
        ...seams,
    };
};
