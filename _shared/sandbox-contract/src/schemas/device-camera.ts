import { z } from "zod";

/* A COMPUTER'S CAMERAS, SEEN AND DRIVEN BY THIS SANDBOX (2026-12-02). One of the owner's computers' cameras (a laptop's
   webcam, a USB one, a capture card), opened THERE by intentic-remoted and carried here over the uplink remoted already
   holds to this sandbox (schemas/device-remote.ts), the same way its sound is (schemas/device-audio.ts): a sensor whose
   consent, indicator and audit belong on the computer being watched, and on a Windows PC a device the distro never has.
   One switch, `seeCamera`, default off, covers seeing through a camera and changing its controls (zoom, focus,
   exposure, pan and tilt), enforced by remoted, never here: a control changes what the camera sees and nothing else.
   It is one of the host capabilities a sandbox may be lent (schemas/host-capabilities.ts).

   The daemon's own calls, on netd's per-device socket like `GET /info` (hosts/remote/remoted-control.ts), never a
   viewer's: they carry no token, and only an agent advertising the `camera` feature (schemas/hosts.ts) is asked.

   | Route | Answer |
   |---|---|
   | `GET /camera/list` | `{ cameras: DeviceCamera[] }`; formats and controls listed only while `seeCamera` is on |
   | `GET /camera/stream?camera=<id>[&width=W][&height=H][&fps=N][&quality=Q]` | 200, `DEVICE_CAMERA_CONTENT_TYPE`, a body of frames (below) until either end closes |
   | `GET /camera/snapshot?camera=<id>[&width=W][&height=H][&quality=Q]` | 200 `image/jpeg`, one settled frame, its capture time in `DEVICE_CAMERA_CAPTURED_HEADER` |
   | `GET /camera/controls?camera=<id>` | `{ controls: DeviceCameraControl[] }` as they stand |
   | `POST /camera/controls?camera=<id>` | body DeviceCameraControlsSet; 200 `{ controls }` as they stand after, 400 `{error, control}` for one it cannot take (nothing changed) |

   Every route but the list answers 403 `{error, switch: "seeCamera"}` with the switch off, 404 no such camera, 409 the
   camera held by another program that will not share it, 501 not on this platform, 503 it would not open (`reason`
   says why: the OS's camera privacy setting, a driver error). A camera opens on the computer only while a stream or a
   snapshot of it is being read (a snapshot over a running stream takes its newest frame), and closes when the last one
   ends: the person at the computer sees "watching", and its light is on, for exactly that long. Reading or changing
   controls opens the device, never its capture. */

// The device feature an agent advertises once its remoted serves the routes above.
export const DEVICE_CAMERA_FEATURE = "camera";

export const DEVICE_CAMERA_LIST_PATH = "/camera/list";
export const DEVICE_CAMERA_STREAM_PATH = "/camera/stream";
export const DEVICE_CAMERA_SNAPSHOT_PATH = "/camera/snapshot";
export const DEVICE_CAMERA_CONTROLS_PATH = "/camera/controls";
export const DEVICE_CAMERA_CONTENT_TYPE = "application/vnd.intentic.camera-frames";
// A snapshot's capture time, `<monoNs> <wallMs>` (the computer's monotonic clock as below, and its wall clock in ms).
export const DEVICE_CAMERA_CAPTURED_HEADER = "x-intentic-captured";

// The one card switch every camera route but the list is held to (schemas/capabilities.ts DeviceScopesSchema).
export const DEVICE_CAMERA_SWITCH = "seeCamera";

/* A camera's id on its computer: `default` (the first available colour camera, as the OS orders them), or the id remoted
   gives each camera, stable across restarts and replugs into the same port: its name made a slug, then six hex digits
   of a hash of the OS's own path for it (the Windows symbolic link, the Linux /dev/v4l/by-path link), as in
   `asus-fhd-webcam-3f2a1c`. */
export const DEVICE_CAMERA_ID = /^(?:default|[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6})$/u;
export const DeviceCameraIdSchema = z.string().regex(DEVICE_CAMERA_ID, "`default` or a camera's id, as `asus-fhd-webcam-3f2a1c`");

// What the camera is: one that sees colour, or an infrared one (Windows Hello's), which most uses do not want.
export const DeviceCameraKindSchema = z.enum(["color", "infrared"]);
export type DeviceCameraKind = z.infer<typeof DeviceCameraKindSchema>;

// Where it points, as far as the OS says: a laptop's or a phone's own (`front`, `back`), or plugged in (`external`).
export const DeviceCameraFacingSchema = z.enum(["front", "back", "external", "unknown"]);

/* A format the camera captures in natively. `mjpeg`: the camera sends JPEG itself and remoted passes each frame on
   untouched; `raw`: it sends uncompressed frames (NV12, YUY2) and remoted encodes JPEG on the computer. A stream picks
   the smallest native format at or above what was asked (the largest when none is), so a frame is never upscaled. */
export const DeviceCameraFormatSchema = z.object({
    width: z.int().positive(),
    height: z.int().positive(),
    fps: z.number().positive(),
    encoding: z.enum(["mjpeg", "raw"]),
});
export type DeviceCameraFormat = z.infer<typeof DeviceCameraFormatSchema>;

/* A control, by the id both OSes' sets share (Windows' IAMCameraControl and IAMVideoProcAmp, V4L2's user and camera
   classes), kebab-case: brightness, contrast, saturation, sharpness, gamma, hue, gain, white-balance,
   backlight-compensation, power-line-frequency, exposure, focus, zoom, pan, tilt, roll, iris. A camera lists only those
   it has; an id outside this set (a vendor's) is listed as the OS names it, slugged. */
export const DEVICE_CAMERA_CONTROL_ID = /^[a-z][a-z0-9-]{0,47}$/u;
export const DeviceCameraControlIdSchema = z.string().regex(DEVICE_CAMERA_CONTROL_ID);

export const DeviceCameraControlSchema = z.object({
    id: DeviceCameraControlIdSchema,
    // In the OS's words ("Exposure", "Focus (absolute)").
    label: z.string(),
    // `range`: an integer from min to max in steps of step; `boolean`: 0 or 1; `menu`: one of `options`' values.
    type: z.enum(["range", "boolean", "menu"]),
    min: z.int(),
    max: z.int(),
    step: z.int().positive(),
    default: z.int(),
    value: z.int(),
    // The camera can set it itself (autofocus, auto exposure), and whether it does now. While `auto` is on, `value` is
    // the camera's last reading, and setting a value turns auto off.
    autoCapable: z.boolean(),
    auto: z.boolean(),
    // A menu's choices (power-line-frequency: 0 "Disabled", 1 "50 Hz", 2 "60 Hz").
    options: z.array(z.object({ value: z.int(), label: z.string() })).optional(),
    // In the units it is in, where the OS says (exposure on Windows: log2 seconds; pan and tilt: degrees).
    unit: z.string().optional(),
});
export type DeviceCameraControl = z.infer<typeof DeviceCameraControlSchema>;

export const DeviceCameraSchema = z.object({
    id: DeviceCameraIdSchema,
    // In the computer's own words ("ASUS FHD webcam", "HD Pro Webcam C920").
    label: z.string(),
    kind: DeviceCameraKindSchema,
    facing: DeviceCameraFacingSchema,
    // Whether it can be opened now (unplugged, the OS's camera privacy setting off for desktop programs), and if not, why.
    available: z.boolean(),
    // Whether `seeCamera` is on for this sandbox.
    granted: z.boolean(),
    reason: z.string().optional(),
    // Native formats and controls, listed only while granted.
    formats: z.array(DeviceCameraFormatSchema).optional(),
    controls: z.array(DeviceCameraControlSchema).optional(),
    // Streams and snapshots of it being read right now, from every sandbox linked to this computer.
    watchers: z.int().nonnegative(),
});
export type DeviceCamera = z.infer<typeof DeviceCameraSchema>;

export const DeviceCamerasSchema = z.object({ cameras: z.array(DeviceCameraSchema) });
export type DeviceCameras = z.infer<typeof DeviceCamerasSchema>;

// What a stream or a snapshot asks for; each left out is the camera's own default format. `quality` is JPEG's, for a
// frame remoted encodes (a camera's own MJPEG is passed on as it came).
export const DEVICE_CAMERA_QUALITY_DEFAULT = 80;

// A control set: a value, or `"auto"` to hand it back to the camera. Applied in the order given, all or none.
export const DeviceCameraControlsSetSchema = z.object({
    set: z.record(DeviceCameraControlIdSchema, z.union([z.int(), z.literal("auto")])),
});
export type DeviceCameraControlsSet = z.infer<typeof DeviceCameraControlsSetSchema>;

// A refused call's body: the switch that is off, or the control it could not take.
export const DeviceCameraRefusalSchema = z.object({
    error: z.string(),
    switch: z.literal(DEVICE_CAMERA_SWITCH).optional(),
    control: DeviceCameraControlIdSchema.optional(),
});
export type DeviceCameraRefusal = z.infer<typeof DeviceCameraRefusalSchema>;

/* THE STREAM'S FRAMES, framed as the sound's are (device-audio.ts): each is `u32 LE length | u8 type | payload`, the
   length counting the type byte and the payload, never more than DEVICE_CAMERA_FRAME_MAX; `monoNs` is the computer's
   monotonic clock (QPC on Windows, CLOCK_MONOTONIC on Linux) in nanoseconds, read when the frame was captured.

   hello (1)  JSON DeviceCameraHello, always first and once.
   frame (2)  u64 seq | u64 monoNs | one whole JPEG image (baseline, with its own Huffman tables, so each decodes alone).
              `seq` counts frames captured, so a hole in it is a frame dropped because the reader fell behind.
   tick  (3)  u64 monoNs: time passed with no frame (a camera that stalls in the dark), at most a second apart, so a
              reader tells a still camera from a dead stream.
   event (4)  JSON DeviceCameraEvent.
   end   (5)  JSON DeviceCameraEnd, last; the body ends after it. A body that ends without one was cut.

   Frames are never queued: a reader that falls behind gets the newest frame next, and the gap in `seq` says how many it
   missed. */
export const DEVICE_CAMERA_FRAME = { hello: 1, frame: 2, tick: 3, event: 4, end: 5 } as const;
export type DeviceCameraFrameType = (typeof DEVICE_CAMERA_FRAME)[keyof typeof DEVICE_CAMERA_FRAME];
// A 4K MJPEG frame at high quality fits with room to spare.
export const DEVICE_CAMERA_FRAME_MAX = 8 * 1024 * 1024;
export const DEVICE_CAMERA_FRAME_HEADER_BYTES = 5;
// seq + monoNs, before a frame's JPEG.
export const DEVICE_CAMERA_PICTURE_HEADER_BYTES = 16;

export const DeviceCameraHelloSchema = z.object({
    v: z.literal(1),
    codec: z.literal("jpeg"),
    camera: DeviceCameraIdSchema,
    label: z.string(),
    // The format captured in, which every frame has until a `format-changed` event.
    width: z.int().positive(),
    height: z.int().positive(),
    fps: z.number().positive(),
    // As in DeviceAudioHello: one reading of both clocks, so a frame's monoNs turns into wall time.
    clock: z.object({ monoNs: z.string().regex(/^[0-9]{1,20}$/u), wallMs: z.number().nonnegative() }),
});
export type DeviceCameraHello = z.infer<typeof DeviceCameraHelloSchema>;

export const DeviceCameraEventSchema = z.discriminatedUnion("kind", [
    // The person at the computer paused it (its indicator, or `intentic-machine remote pause`): capture is closed, its
    // light off, nothing is sent until `resumed`, ticks included, and the reader keeps the stream.
    z.object({ kind: z.literal("paused") }),
    z.object({ kind: z.literal("resumed") }),
    // The camera came back at another size (replugged, another program changed it).
    z.object({ kind: z.literal("format-changed"), width: z.int().positive(), height: z.int().positive(), fps: z.number().positive() }),
    // A control changed, by this sandbox or another, or by the camera's own auto mode switching off.
    z.object({ kind: z.literal("controls-changed") }),
]);
export type DeviceCameraEvent = z.infer<typeof DeviceCameraEventSchema>;

// Why a stream ended: the switch was turned off (`revoked`), the camera went away and would not come back (`lost`),
// remoted is stopping (`shutdown`), or capture failed (`error`, with remoted's words).
export const DeviceCameraEndReasonSchema = z.enum(["revoked", "lost", "shutdown", "error"]);
export type DeviceCameraEndReason = z.infer<typeof DeviceCameraEndReasonSchema>;
export const DeviceCameraEndSchema = z.object({ reason: DeviceCameraEndReasonSchema, message: z.string().optional() });
export type DeviceCameraEnd = z.infer<typeof DeviceCameraEndSchema>;

/* Both ends hold their codec to these bytes (remoted's camera wire tests and the daemon's): a hello, one frame (seq 3,
   monoNs 1_000_000_000, the four bytes FF D8 FF D9: a JPEG's start and end markers, which no decoder needs to accept),
   a tick (monoNs 2_000_000_000) and an end. */
export const DEVICE_CAMERA_TEST_VECTOR = {
    hello: {
        v: 1,
        codec: "jpeg",
        camera: "asus-fhd-webcam-3f2a1c",
        label: "ASUS FHD webcam",
        width: 1280,
        height: 720,
        fps: 30,
        clock: { monoNs: "1000000000", wallMs: 1_764_590_400_000 },
    } satisfies DeviceCameraHello,
    frameHex: "1500000002" + "0300000000000000" + "00ca9a3b00000000" + "ffd8ffd9",
    tickHex: "0900000003" + "0094357700000000",
    end: { reason: "revoked" } satisfies DeviceCameraEnd,
} as const;
