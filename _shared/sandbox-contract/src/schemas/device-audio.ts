import { z } from "zod";

/* A COMPUTER'S SOUND, HEARD BY THIS SANDBOX (2026-12-01). What one of the owner's computers plays, its microphone, or one
   program's sound, captured THERE by intentic-remoted and carried here over the uplink remoted already holds to this
   sandbox (schemas/device-remote.ts), so a sandbox anywhere hears any connected computer, the one it runs on included.
   Not a device passed into the container the way the GPU is: on a Windows PC the sound lives on the metal (WASAPI),
   never in the distro, and a microphone is a sensor whose consent, indicator and audit belong on the computer being
   listened to. The two switches below are that consent, enforced by remoted, never here.

   The daemon's own calls, on netd's per-device socket like `GET /info` (hosts/remote/remoted-control.ts), never a
   viewer's: they carry no token, and only an agent advertising the `audio` feature (schemas/hosts.ts) is asked.

   | Route | Answer |
   |---|---|
   | `GET /audio/sources` | `{ sources: DeviceAudioSource[] }`: the defaults, each output and microphone endpoint, and the programs playing sound (listed only while `hearOutput` is on) |
   | `GET /audio/stream?source=<id>[&channels=1\|2][&exclude=<pid>,…]` | 200, `DEVICE_AUDIO_CONTENT_TYPE`, a body of frames (below) until either end closes; 403 `{error, switch}` with the switch off, 404 no such source, 501 not on this platform, 503 capture would not open |

   A source opens on the computer only while a stream of it is being read, and closes when the last one ends: the person
   at the computer sees "listening" for exactly that long. */

// The device feature an agent advertises once its remoted serves the routes above.
export const DEVICE_AUDIO_FEATURE = "audio";

export const DEVICE_AUDIO_SOURCES_PATH = "/audio/sources";
export const DEVICE_AUDIO_STREAM_PATH = "/audio/stream";
export const DEVICE_AUDIO_CONTENT_TYPE = "application/vnd.intentic.audio-frames";

// What a source is: everything the computer plays (WASAPI loopback of the default output, a PulseAudio/PipeWire sink's
// monitor), its default microphone, or one program's sound alone (Windows 10 2004+ process loopback, a Pulse sink input).
export const DeviceAudioSourceKindSchema = z.enum(["output", "mic", "app"]);
export type DeviceAudioSourceKind = z.infer<typeof DeviceAudioSourceKindSchema>;

// The switch each kind is held to (schemas/capabilities.ts DeviceScopesSchema): a program's sound is part of what the
// computer plays.
export const DEVICE_AUDIO_SWITCH = {
    output: "hearOutput",
    mic: "hearMic",
    app: "hearOutput",
} as const satisfies Record<DeviceAudioSourceKind, "hearOutput" | "hearMic">;

// A source's id on its computer: `output` and `mic` (whichever output and microphone are the computer's default, followed
// when the default changes), `output:<endpoint>` and `mic:<endpoint>` (one device alone, as `mic:usb-microphone-3f2a1c`,
// the endpoint id made like a camera's: its name slugged, then six hex digits of a hash of the OS's id for it), or
// `app:<pid>` (the program's process tree is heard, so a browser's or a meeting app's helper processes come with it).
// (2026-12-02) Endpoints added: rog has Speakers and Headphones, a microphone array and a jack microphone, and the
// default alone could reach one of each.
export const DEVICE_AUDIO_ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6}$/u;
export const DEVICE_AUDIO_SOURCE_ID = /^(?:(?:output|mic)(?::[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6})?|app:[1-9][0-9]{0,9})$/u;
export const DeviceAudioSourceIdSchema = z.string().regex(DEVICE_AUDIO_SOURCE_ID, "`output`, `mic`, `output:<endpoint>`, `mic:<endpoint>` or `app:<pid>`");

export const DeviceAudioSourceSchema = z.object({
    id: DeviceAudioSourceIdSchema,
    kind: DeviceAudioSourceKindSchema,
    // In the computer's own words: the output device's name ("Speakers (Realtek)"), the microphone's, the program's.
    label: z.string(),
    // For `output:<endpoint>` and `mic:<endpoint>`, the endpoint id; and whether this endpoint is the computer's default
    // now (so `output` or `mic` hears the same).
    endpoint: z.string().regex(DEVICE_AUDIO_ENDPOINT_ID).optional(),
    isDefault: z.boolean().optional(),
    // A program's process id and executable name ("Teams.exe"), for `app` alone.
    pid: z.int().positive().optional(),
    process: z.string().optional(),
    // Whether it can be opened now (a computer with no microphone has none), and if not, why.
    available: z.boolean(),
    // Whether its switch is on for this sandbox.
    granted: z.boolean(),
    reason: z.string().optional(),
    // Streams of it being read right now, from every sandbox linked to this computer.
    listeners: z.int().nonnegative(),
});
export type DeviceAudioSource = z.infer<typeof DeviceAudioSourceSchema>;

export const DeviceAudioSourcesSchema = z.object({ sources: z.array(DeviceAudioSourceSchema) });
export type DeviceAudioSources = z.infer<typeof DeviceAudioSourcesSchema>;

// A refused stream's body: which switch is off, in its card's key.
export const DeviceAudioRefusalSchema = z.object({ error: z.string(), switch: z.enum(["hearOutput", "hearMic"]).optional() });
export type DeviceAudioRefusal = z.infer<typeof DeviceAudioRefusalSchema>;

/* THE STREAM'S FRAMES. Each is `u32 LE length | u8 type | payload`, the length counting the type byte and the payload,
   never more than DEVICE_AUDIO_FRAME_MAX. Integers are little-endian; `monoNs` is the computer's monotonic clock (QPC on
   Windows, CLOCK_MONOTONIC on Linux) in nanoseconds, read where the sound was captured.

   hello (1)  JSON DeviceAudioHello, always first and once.
   audio (2)  u64 seq | u64 monoNs | one Opus packet: `frameMs` of sound whose first sample was captured at monoNs.
              `seq` counts packets sent, so a hole in it is a packet lost; silence is not sent, so a jump in monoNs is
              only time with nothing to hear.
   tick  (3)  u64 monoNs: time passed with nothing sent, at most a second apart, so a reader can close a phrase when the
              sound stops and can tell a quiet computer from a dead stream.
   event (4)  JSON DeviceAudioEvent: something the reader should know mid-stream.
   end   (5)  JSON DeviceAudioEnd, last; the body ends after it. A body that ends without one was cut. */
export const DEVICE_AUDIO_FRAME = { hello: 1, audio: 2, tick: 3, event: 4, end: 5 } as const;
export type DeviceAudioFrameType = (typeof DEVICE_AUDIO_FRAME)[keyof typeof DEVICE_AUDIO_FRAME];
export const DEVICE_AUDIO_FRAME_MAX = 64 * 1024;
// u32 length + u8 type.
export const DEVICE_AUDIO_FRAME_HEADER_BYTES = 5;
// seq + monoNs, before an audio frame's Opus packet.
export const DEVICE_AUDIO_PACKET_HEADER_BYTES = 16;

// The sound's coding, fixed for version 1: Opus at 48 kHz, 20 ms packets.
export const DEVICE_AUDIO_SAMPLE_RATE = 48_000;
export const DEVICE_AUDIO_FRAME_MS = 20;

export const DeviceAudioHelloSchema = z.object({
    v: z.literal(1),
    codec: z.literal("opus"),
    sampleRate: z.literal(DEVICE_AUDIO_SAMPLE_RATE),
    channels: z.union([z.literal(1), z.literal(2)]),
    frameMs: z.literal(DEVICE_AUDIO_FRAME_MS),
    source: DeviceAudioSourceIdSchema,
    label: z.string(),
    // One reading of both clocks at the stream's start, so a packet's monoNs turns into wall time: wallMs + (monoNs -
    // clock.monoNs) / 1e6. monoNs is a decimal string, since a u64 does not fit a JSON number.
    clock: z.object({ monoNs: z.string().regex(/^[0-9]{1,20}$/u), wallMs: z.number().nonnegative() }),
});
export type DeviceAudioHello = z.infer<typeof DeviceAudioHelloSchema>;

export const DeviceAudioEventSchema = z.discriminatedUnion("kind", [
    // The output or microphone the source follows changed (headphones plugged in); the sound goes on from the new one.
    z.object({ kind: z.literal("device-changed"), label: z.string() }),
    // The person at the computer paused listening (its indicator, or `intentic-machine remote pause`): nothing is sent
    // until `resumed`, ticks included, and the reader keeps the stream.
    z.object({ kind: z.literal("paused") }),
    z.object({ kind: z.literal("resumed") }),
    // This much sound was captured and dropped because the stream could not keep up.
    z.object({ kind: z.literal("overrun"), droppedMs: z.int().positive() }),
]);
export type DeviceAudioEvent = z.infer<typeof DeviceAudioEventSchema>;

// Why a stream ended: its switch was turned off (`revoked`), the source went away and would not come back (`lost`),
// remoted is stopping (`shutdown`), or capture failed (`error`, with remoted's words).
export const DeviceAudioEndReasonSchema = z.enum(["revoked", "lost", "shutdown", "error"]);
export type DeviceAudioEndReason = z.infer<typeof DeviceAudioEndReasonSchema>;
export const DeviceAudioEndSchema = z.object({ reason: DeviceAudioEndReasonSchema, message: z.string().optional() });
export type DeviceAudioEnd = z.infer<typeof DeviceAudioEndSchema>;

/* Both ends hold their codec to these bytes (remoted's audio wire tests and the daemon's): a hello, one audio packet
   (seq 7, monoNs 1_000_000_000, the Opus packet 0xF8 0xFF 0xFE, a 20 ms CELT silence), a tick (monoNs
   2_000_000_000) and an end. */
export const DEVICE_AUDIO_TEST_VECTOR = {
    hello: {
        v: 1,
        codec: "opus",
        sampleRate: DEVICE_AUDIO_SAMPLE_RATE,
        channels: 1,
        frameMs: DEVICE_AUDIO_FRAME_MS,
        source: "output",
        label: "Speakers",
        clock: { monoNs: "1000000000", wallMs: 1_764_590_400_000 },
    } satisfies DeviceAudioHello,
    // Hex of the four frames in order, hello's JSON serialized exactly as `JSON.stringify(hello)` writes it.
    audioHex: "1400000002" + "0700000000000000" + "00ca9a3b00000000" + "f8fffe",
    tickHex: "0900000003" + "0094357700000000",
    end: { reason: "revoked" } satisfies DeviceAudioEnd,
} as const;
