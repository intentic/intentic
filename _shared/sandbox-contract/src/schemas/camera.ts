import { z } from "zod";
import {
    DeviceCameraControlIdSchema,
    DeviceCameraControlSchema,
    DeviceCameraFacingSchema,
    DeviceCameraFormatSchema,
    DeviceCameraIdSchema,
    DeviceCameraKindSchema,
} from "./device-camera.js";

/* THE OWNER'S COMPUTERS' CAMERAS, AS THIS SANDBOX OFFERS THEM (2026-12-02). The daemon's camera broker (hosts/camera/)
   opens a computer's camera stream (schemas/device-camera.ts) while something here reads it, and offers it the ways
   sound is offered (schemas/audio.ts): `host-camera` (a snapshot, a clip, a live MJPEG stream on stdout or on a local
   port any program reads, the camera's controls), the agents' `camera` tools (a snapshot straight into the model,
   controls), and watching sessions that keep frames and wake a conversation when the scene changes. One device stream
   feeds every reader of a camera, and closes when the last one stops. */

// A camera as this sandbox names it: the device, then its camera id there. `rog:default`, `rog:asus-fhd-webcam-3f2a1c`.
export const CAMERA_REF = /^([A-Za-z0-9_-]{1,64}):(default|[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6})$/u;
export const CameraRefSchema = z.string().regex(CAMERA_REF, "`<device>:default` or `<device>:<camera id>`");
export type CameraRef = z.infer<typeof CameraRefSchema>;

/** A ref split into its device and the camera id there; undefined for one that is not a ref. */
export const parseCameraRef = (ref: string): { readonly device: string; readonly camera: string } | undefined => {
    const match = CAMERA_REF.exec(ref);
    return match?.[1] === undefined || match[2] === undefined ? undefined : { device: match[1], camera: match[2] };
};

// What `host-camera list`, the `camera` tools and the editor list: every connected computer's cameras, granted or not,
// so an agent can tell the owner which switch to turn on rather than guess.
export const CameraSchema = z.object({
    ref: CameraRefSchema,
    device: z.string(),
    camera: DeviceCameraIdSchema,
    label: z.string(),
    kind: DeviceCameraKindSchema,
    facing: DeviceCameraFacingSchema,
    available: z.boolean(),
    granted: z.boolean(),
    // Why it cannot be opened: the switch that is off by its card label, the device offline, an agent too old.
    reason: z.string().optional(),
    // A device stream of it is open now, and how many readers in this sandbox share it.
    live: z.boolean(),
    readers: z.int().nonnegative(),
    formats: z.array(DeviceCameraFormatSchema).optional(),
    controls: z.array(DeviceCameraControlSchema).optional(),
});
export type Camera = z.infer<typeof CameraSchema>;

export const CamerasSchema = z.object({ cameras: z.array(CameraSchema) });
export type Cameras = z.infer<typeof CamerasSchema>;

// The size asked of a stream or a snapshot; each left out is the camera's own default format.
const sizeArgs = {
    width: z.int().min(16).max(7680).optional().describe("Width in pixels to capture at; the camera's nearest native format at or above it is used."),
    height: z.int().min(16).max(4320).optional().describe("Height in pixels to capture at."),
};

// The `camera` tools' `snapshot`: one settled frame, returned to the model as an image and kept in the workspace.
export const SnapshotArgs = {
    camera: CameraRefSchema.describe("Which camera: `<device>:default` (that computer's first colour camera) or a ref `cameras` lists."),
    ...sizeArgs,
    save: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe("Also write the full-size JPEG here (a path in the workspace). It is always kept under .intentic/records/camera/snapshots/ besides."),
};
export const SnapshotInputSchema = z.object(SnapshotArgs);
export type SnapshotInput = z.infer<typeof SnapshotInputSchema>;

// The `camera` tools' `controls`: read a camera's controls, and set some first when `set` is given.
export const ControlsArgs = {
    camera: CameraRefSchema.describe("Which camera."),
    set: z
        .record(DeviceCameraControlIdSchema, z.union([z.int(), z.literal("auto")]))
        .optional()
        .describe("Controls to change first, by id (`zoom`, `focus`, `exposure`, `pan`, `tilt`, `brightness`…): a value within the control's range, or `\"auto\"` to hand it back to the camera. All or none."),
};
export const ControlsInputSchema = z.object(ControlsArgs);
export type ControlsInput = z.infer<typeof ControlsInputSchema>;

/* WATCHING SESSIONS: the camera's counterpart of a listening session. A session keeps one frame every `everySeconds`
   into its folder and, with `onChange`, compares each frame with the last kept one (downscaled greyscale, the share of
   pixels that moved) and keeps every frame past the threshold too, waking the conversation that started it when
   `wakeOnChange`. Its events file says what was kept and why, so an agent reads the session's history without looking at
   every frame. */
export const WatchingIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/u);
export const WatchingStateSchema = z.enum(["starting", "watching", "reconnecting", "stopped"]);
export type WatchingState = z.infer<typeof WatchingStateSchema>;
export const WatchingStopReasonSchema = z.enum(["asked", "time-limit", "revoked", "lost", "error"]);
export type WatchingStopReason = z.infer<typeof WatchingStopReasonSchema>;

export const WatchStartArgs = {
    camera: CameraRefSchema.describe("Which camera to watch."),
    ...sizeArgs,
    everySeconds: z
        .number()
        .min(0.2)
        .max(3600)
        .optional()
        .describe("Keep one frame this often (a timelapse). Left out with `onChange`, only changes are kept; left out without it, one every 10 s."),
    onChange: z
        .number()
        .min(0.001)
        .max(1)
        .optional()
        .describe("Also keep a frame when this share of the picture changed since the last kept one (0.02 is a person walking past at a few metres; 0.2 is the lights going off)."),
    wakeOnChange: z.boolean().optional().describe("When a change past `onChange` is seen, continue the conversation that started the session with that frame. At most once a minute."),
    maxMinutes: z.int().min(1).max(24 * 60).optional().describe("Stop by itself after this long. Left out, the sandbox's `camera.maxWatchMinutes`."),
};
export const WatchStartInputSchema = z.object(WatchStartArgs);
export type WatchStartInput = z.infer<typeof WatchStartInputSchema>;

export const WatchingSessionSchema = z.object({
    id: WatchingIdSchema,
    camera: CameraRefSchema,
    label: z.string(),
    state: WatchingStateSchema,
    startedAt: z.iso.datetime(),
    stoppedAt: z.iso.datetime().optional(),
    stopReason: WatchingStopReasonSchema.optional(),
    // The conversation that started it, which `wakeOnChange` continues; absent for one started from the editor or the CLI.
    conversationId: z.string().optional(),
    everySeconds: z.number().positive().optional(),
    onChange: z.number().positive().optional(),
    wakeOnChange: z.boolean(),
    // Where its frames are kept (one JPEG each, named by capture time) and its events appended (one WatchEvent a line).
    framesDir: z.string(),
    eventsPath: z.string(),
    frames: z.int().nonnegative(),
    changes: z.int().nonnegative(),
    endsAt: z.iso.datetime(),
});
export type WatchingSession = z.infer<typeof WatchingSessionSchema>;

/* WHAT A SESSION'S EVENTS FILE HOLDS, one event per line. Times are wall time at the computer that captured the frame
   (the device stream's clock mapping). `file` is the kept frame's name in the session's frames folder. */
export const WatchEventSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("started"), at: z.iso.datetime(), camera: CameraRefSchema, label: z.string(), width: z.int().positive(), height: z.int().positive() }),
    z.object({ type: z.literal("frame"), at: z.iso.datetime(), file: z.string(), why: z.enum(["interval", "change"]), change: z.number().min(0).max(1).optional() }),
    // Time nothing could be seen: the stream dropped or the person at the computer paused it.
    z.object({ type: z.literal("gap"), start: z.iso.datetime(), end: z.iso.datetime(), reason: z.enum(["reconnecting", "paused"]) }),
    z.object({ type: z.literal("note"), at: z.iso.datetime(), text: z.string() }),
    z.object({ type: z.literal("stopped"), at: z.iso.datetime(), reason: WatchingStopReasonSchema, message: z.string().optional() }),
]);
export type WatchEvent = z.infer<typeof WatchEventSchema>;

/* THE CAMERA SETTINGS, read on each start, so a change applies to the next one. */
export const CameraSettingsSchema = z.object({
    maxWatchMinutes: z
        .int()
        .min(1)
        .max(24 * 60)
        .default(240)
        .describe("How long a watching session runs before it stops by itself, unless the session asked for less."),
    keepFramesDays: z
        .int()
        .min(0)
        .max(365)
        .default(7)
        .describe("How long frames kept by watching sessions and snapshots are kept, in days. Zero removes a session's frames when it stops."),
});
export type CameraSettings = z.infer<typeof CameraSettingsSchema>;

// The settings' `camera` field, described here so settings.ts holds one line for it, as it does `audio`.
export const cameraSetting = CameraSettingsSchema.prefault({}).describe(
    "How this sandbox uses the cameras of the owner's computers, where their cards allow it: how long a watching session runs, and how long kept frames and snapshots stay.",
);
