import {
    DEVICE_AUDIO_FRAME,
    DEVICE_AUDIO_FRAME_MAX,
    type DeviceAudioEvent,
    DeviceAudioEndSchema,
    DeviceAudioEventSchema,
    type DeviceAudioHello,
    DeviceAudioHelloSchema,
} from "@intentic/sandbox-contract/schemas/device-audio";
import { type DeviceFrame, frameReader } from "../remote/device-frames.js";

export interface AudioPacketFrame {
    readonly type: "audio";
    readonly seq: number;
    readonly monoNs: bigint;
    readonly packet: Uint8Array;
}

export type DeviceAudioFrame = DeviceFrame<DeviceAudioHello, DeviceAudioEvent, AudioPacketFrame>;

/** A device audio stream's body (schemas/device-audio.ts), read as frames. */
export const deviceAudioFrames = frameReader<DeviceAudioHello, DeviceAudioEvent, AudioPacketFrame>({
    what: "audio",
    types: DEVICE_AUDIO_FRAME,
    mediaType: DEVICE_AUDIO_FRAME.audio,
    maxBytes: DEVICE_AUDIO_FRAME_MAX,
    hello: DeviceAudioHelloSchema,
    event: DeviceAudioEventSchema,
    end: DeviceAudioEndSchema.strip(),
    media: (seq, monoNs, packet) => ({ type: "audio", seq, monoNs, packet }),
});
