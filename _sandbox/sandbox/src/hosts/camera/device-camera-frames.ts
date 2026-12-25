import {
    DEVICE_CAMERA_FRAME,
    DEVICE_CAMERA_FRAME_MAX,
    type DeviceCameraEvent,
    DeviceCameraEndSchema,
    DeviceCameraEventSchema,
    type DeviceCameraHello,
    DeviceCameraHelloSchema,
} from "@intentic/sandbox-contract/schemas/device-camera";
import { type DeviceFrame, frameReader } from "../remote/device-frames.js";

// `jpeg` is one whole image.
export interface PictureFrame {
    readonly type: "frame";
    readonly seq: number;
    readonly monoNs: bigint;
    readonly jpeg: Uint8Array;
}

export type DeviceCameraFrame = DeviceFrame<DeviceCameraHello, DeviceCameraEvent, PictureFrame>;

/** A device camera stream's body (schemas/device-camera.ts), read as frames. */
export const deviceCameraFrames = frameReader<DeviceCameraHello, DeviceCameraEvent, PictureFrame>({
    what: "camera",
    types: DEVICE_CAMERA_FRAME,
    mediaType: DEVICE_CAMERA_FRAME.frame,
    maxBytes: DEVICE_CAMERA_FRAME_MAX,
    hello: DeviceCameraHelloSchema,
    event: DeviceCameraEventSchema,
    end: DeviceCameraEndSchema.strip(),
    media: (seq, monoNs, jpeg) => ({ type: "frame", seq, monoNs, jpeg }),
});
