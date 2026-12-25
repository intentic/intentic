import type { DeviceCameraEvent, DeviceCameraHello } from "@intentic/sandbox-contract/schemas/device-camera";
import { openSensorStream, type SensorDeps, type SensorStream, type StreamReader } from "../remote/sensor-stream.js";
import { refusedWords, switchOffWords } from "./camera-listing.js";
import type { CameraFrameItem, CameraItem, CameraSlot } from "./camera-reader.js";
import type { PictureFrame } from "./device-camera-frames.js";
import type { CameraRefusal, RemotedCamera } from "./remoted-camera.js";

/* A CAMERA'S DEVICE STREAM (remote/sensor-stream.ts), one per camera and size. It keeps the newest frame, which a
   snapshot asked while it runs takes instead of opening the camera again. */

// What the stream asks the computer for: the size every reader of it shares, and the first reader's rate and quality.
export interface StreamFormat {
    readonly width?: number;
    readonly height?: number;
    readonly fps?: number;
    readonly quality?: number;
}

export interface CameraStreamDeps extends SensorDeps {
    readonly remoted: (uplinkId: string) => RemotedCamera;
}

// What the hello said the stream is.
interface StreamHeard {
    readonly label: string;
    readonly width: number;
    readonly height: number;
    readonly fps: number;
}

export interface CameraStream extends SensorStream<CameraSlot> {
    readonly key: string;
    readonly heard: () => StreamHeard | undefined;
    // The newest frame the computer sent while connected, and when it reached this daemon (its own clock).
    readonly newest: () => { readonly frame: CameraFrameItem; readonly receivedAt: number } | undefined;
}

/** A camera's device stream at one size, opened now for its first reader. */
export const openCameraStream = (
    { ref, key, device, camera }: { readonly ref: string; readonly key: string; readonly device: string; readonly camera: string },
    format: StreamFormat,
    deps: CameraStreamDeps,
): CameraStream => {
    const readers = new Set<StreamReader<CameraSlot>>();
    const tell = (item: Exclude<CameraItem, CameraFrameItem>): void => {
        for (const reader of readers) {
            reader.sink.push(item);
        }
    };
    let heard: StreamHeard | undefined;
    let newest: { readonly frame: CameraFrameItem; readonly receivedAt: number } | undefined;
    const freshest = () => (stream.live() ? newest : undefined);
    const formatChanged = (label: string, { width, height, fps }: Omit<StreamHeard, "label">): void => {
        heard = { label, width, height, fps };
        tell({ type: "format-changed", width, height, fps });
    };
    const stream = openSensorStream<DeviceCameraHello, DeviceCameraEvent, PictureFrame, CameraSlot, CameraRefusal>(
        {
            ref,
            device,
            what: "camera",
            named: { camera: ref },
            open: (uplinkId, signal) => deps.remoted(uplinkId).stream({ camera, ...format, signal }),
            refusedWords: (refused) => refusedWords(device, refused),
            revokedWords: switchOffWords(device),
            hello: (hello) => {
                const { label, width, height, fps } = hello;
                newest = undefined;
                if (heard !== undefined && (heard.width !== width || heard.height !== height || heard.fps !== fps)) {
                    formatChanged(label, hello);
                }
                heard = { label, width, height, fps };
                return { label, width, height };
            },
            greet: (slot) => {
                if (heard !== undefined) {
                    slot.push({ type: "start", ...heard });
                }
                const last = freshest();
                if (last !== undefined) {
                    slot.frame(last.frame);
                }
            },
            media: ({ seq, jpeg }, wallMs) => {
                const frame: CameraFrameItem = { type: "frame", seq, wallMs, jpeg, width: heard?.width ?? 0, height: heard?.height ?? 0 };
                newest = { frame, receivedAt: deps.now() };
                for (const reader of readers) {
                    reader.sink.frame(frame);
                }
                return wallMs;
            },
            event: (event) => {
                if (event.kind === "format-changed") {
                    formatChanged(heard?.label ?? ref, event);
                } else if (event.kind === "controls-changed") {
                    tell({ type: "controls-changed" });
                } else {
                    tell({ type: event.kind, wallMs: deps.now() });
                }
            },
        },
        readers,
        deps,
    );
    return { ...stream, key, heard: () => heard, newest: freshest };
};
