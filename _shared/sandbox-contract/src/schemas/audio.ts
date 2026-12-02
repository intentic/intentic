import { z } from "zod";
import { DeviceAudioSourceIdSchema, DeviceAudioSourceKindSchema } from "./device-audio.js";
import { SpeechEngineSchema } from "./speech.js";

/* THE OWNER'S COMPUTERS' SOUND, AS THIS SANDBOX OFFERS IT (2026-12-01). The daemon's audio broker (hosts/audio/) opens a
   computer's stream (schemas/device-audio.ts) while something here reads it, and offers it three ways: `host-audio
   record` (raw sound on stdout or into a file), a PulseAudio source per stream that any program records from, and a
   listening session that transcribes it into a transcript an agent reads through its `audio` tools. One device stream
   feeds every reader of a source, and closes when the last one stops. */

// A source as this sandbox names it: the device, then its id there. `rog:output`, `rog:mic`,
// `rog:mic:microphone-array-realtek-r-audio-3f2a1c`, `rog:app:4120`.
export const AUDIO_SOURCE_REF = /^([A-Za-z0-9_-]{1,64}):((?:(?:output|mic)(?::[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6})?|app:[1-9][0-9]{0,9}))$/u;
export const AudioSourceRefSchema = z
    .string()
    .regex(AUDIO_SOURCE_REF, "`<device>:output`, `<device>:mic`, `<device>:output:<endpoint>`, `<device>:mic:<endpoint>` or `<device>:app:<pid>`");
export type AudioSourceRef = z.infer<typeof AudioSourceRefSchema>;

/** A ref split into its device and the source id there; undefined for one that is not a ref. */
export const parseAudioSourceRef = (ref: string): { readonly device: string; readonly source: string } | undefined => {
    const match = AUDIO_SOURCE_REF.exec(ref);
    return match?.[1] === undefined || match[2] === undefined ? undefined : { device: match[1], source: match[2] };
};

// What `host-audio sources`, the `audio` tools and the editor list: every connected computer's sources, granted or not,
// so an agent can tell the owner which switch to turn on rather than guess.
export const AudioSourceSchema = z.object({
    ref: AudioSourceRefSchema,
    device: z.string(),
    source: DeviceAudioSourceIdSchema,
    kind: DeviceAudioSourceKindSchema,
    label: z.string(),
    endpoint: z.string().optional(),
    isDefault: z.boolean().optional(),
    pid: z.int().positive().optional(),
    process: z.string().optional(),
    available: z.boolean(),
    granted: z.boolean(),
    // Why it cannot be opened: the switch that is off by its card label, the device offline, an agent too old.
    reason: z.string().optional(),
    // A device stream of it is open now, and how many readers in this sandbox share it.
    live: z.boolean(),
    readers: z.int().nonnegative(),
    // The PulseAudio source it is offered as here (`rog.output`, `rog.mic.<endpoint>`, `rog.app-4120`), recordable by any
    // program while the sandbox's audio server runs.
    pulseSource: z.string().optional(),
});
export type AudioSource = z.infer<typeof AudioSourceSchema>;

export const AudioSourcesSchema = z.object({ sources: z.array(AudioSourceSchema) });
export type AudioSources = z.infer<typeof AudioSourcesSchema>;

// A listening session's state: opening the device stream, hearing, waiting for a dropped stream to come back, or ended.
export const ListeningStateSchema = z.enum(["starting", "listening", "reconnecting", "stopped"]);
export type ListeningState = z.infer<typeof ListeningStateSchema>;

// Why a session ended: asked to, its time ran out, the source's switch went off, or the device stream would not come back.
export const ListeningStopReasonSchema = z.enum(["asked", "time-limit", "revoked", "lost", "error"]);
export type ListeningStopReason = z.infer<typeof ListeningStopReasonSchema>;

// A start's fields as they stand, for the `audio` tools' `listen`, which takes them as its arguments.
export const ListenStartArgs = {
    source: AudioSourceRefSchema.describe(
        "What to listen to: `<device>:output` (everything the computer plays), `<device>:mic` (its default microphone), `<device>:output:<endpoint>` or `<device>:mic:<endpoint>` (one output or microphone, as `sources` lists them), or `<device>:app:<pid>` (one program alone).",
    ),
    language: z
        .string()
        .min(2)
        .max(16)
        .optional()
        .describe("The language spoken, as a BCP 47 tag (`en`, `pl-PL`). Left out, the sandbox's audio setting, then the model's own detection."),
    diarize: z.boolean().optional().describe("Label each segment with who spoke (`S1`, `S2`…). Slower, and fetches a speaker model the first time."),
    wakeOn: z
        .string()
        .min(2)
        .max(200)
        .optional()
        .describe("A phrase (case-insensitive) that, when heard, continues the conversation that started the session with the segment that held it."),
    maxMinutes: z.int().min(1).max(24 * 60).optional().describe("Stop by itself after this long. Left out, the sandbox's `audio.maxListenMinutes`."),
    record: z.boolean().optional().describe("Also keep the sound itself, as Ogg Opus beside the transcript, removed after `audio.keepRecordingsDays`."),
};
export const ListenStartInputSchema = z.object(ListenStartArgs);
export type ListenStartInput = z.infer<typeof ListenStartInputSchema>;

// A session's id: what names its folder, so nothing in it can reach outside one.
export const ListeningIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/u);

export const ListeningSessionSchema = z.object({
    id: ListeningIdSchema,
    source: AudioSourceRefSchema,
    label: z.string(),
    state: ListeningStateSchema,
    startedAt: z.iso.datetime(),
    stoppedAt: z.iso.datetime().optional(),
    stopReason: ListeningStopReasonSchema.optional(),
    // The conversation that started it, which `wakeOn` continues; absent for one started from the editor or the CLI.
    conversationId: z.string().optional(),
    language: z.string().optional(),
    engine: SpeechEngineSchema.optional(),
    diarize: z.boolean(),
    wakeOn: z.string().optional(),
    // Where its transcript events are appended (one JSON TranscriptEvent per line), and its sound when `record` asked.
    transcriptPath: z.string(),
    recordingPath: z.string().optional(),
    segments: z.int().nonnegative(),
    // The time a session may run before it stops by itself.
    endsAt: z.iso.datetime(),
});
export type ListeningSession = z.infer<typeof ListeningSessionSchema>;

/* WHAT A TRANSCRIPT HOLDS, one event per line. Times are wall time at the computer that captured the sound (the device
   stream's clock mapping), so a transcript lines up with a screen recording of the same computer. A `partial` segment is
   a running guess at speech still going on, replaced by the `final` one of the same id. */
export const TranscriptSegmentSchema = z.object({
    type: z.literal("segment"),
    id: z.int().nonnegative(),
    final: z.boolean(),
    start: z.iso.datetime(),
    end: z.iso.datetime(),
    text: z.string(),
    // `S1`, `S2`… with diarization on: the same voice keeps its label for the whole session.
    speaker: z.string().optional(),
    language: z.string().optional(),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const TranscriptEventSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("started"), at: z.iso.datetime(), source: AudioSourceRefSchema, label: z.string() }),
    TranscriptSegmentSchema,
    // Time nothing was heard because nothing could be: the stream dropped, the person at the computer paused it, or sound
    // was dropped to keep up. Silence is not a gap.
    z.object({
        type: z.literal("gap"),
        start: z.iso.datetime(),
        end: z.iso.datetime(),
        reason: z.enum(["reconnecting", "paused", "overrun"]),
    }),
    z.object({ type: z.literal("note"), at: z.iso.datetime(), text: z.string() }),
    z.object({ type: z.literal("stopped"), at: z.iso.datetime(), reason: ListeningStopReasonSchema, message: z.string().optional() }),
]);
export type TranscriptEvent = z.infer<typeof TranscriptEventSchema>;

/* THE AUDIO SETTINGS. Read by the broker and the listening sessions on each start, so a change applies to the next one.
   Transcription runs on the CPU and there is no switch for the GPU (2026-12-01): sherpa-onnx's Node addon ships CPU-only,
   and ONNX Runtime's CUDA path would add 1.5-2.5 GB of CUDA and cuDNN to the image for what Parakeet already does faster
   than real time on two cores. A GPU-sized model belongs on a host endpoint, as the llama.cpp pack's do. */
export const AudioEngineChoiceSchema = z.enum(["auto", "parakeet", "whisper"]);
export const AudioSettingsSchema = z.object({
    engine: AudioEngineChoiceSchema.default("auto").describe(
        "Which model transcribes listening sessions. `auto` (the default): Parakeet for the 25 European languages it knows, Whisper for the rest. `whisper` always, for its broader language coverage at a higher cost.",
    ),
    language: z
        .string()
        .min(2)
        .max(16)
        .optional()
        .describe("The language a listening session expects when it is not told, as a BCP 47 tag. Left out, the model detects it."),
    diarize: z.boolean().default(false).describe("Whether listening sessions label who spoke by default. Each session can still choose."),
    maxListenMinutes: z
        .int()
        .min(1)
        .max(24 * 60)
        .default(240)
        .describe("How long a listening session runs before it stops by itself, unless the session asked for less."),
    keepRecordingsDays: z
        .int()
        .min(0)
        .max(365)
        .default(7)
        .describe("How long a session's recorded sound is kept when it asked to record, in days. Zero removes it when the session stops. Transcripts follow the retention settings."),
});
export type AudioSettings = z.infer<typeof AudioSettingsSchema>;

// The settings' `audio` field, described here so settings.ts holds one line for it, as it does `remoteIceServers`.
export const audioSetting = AudioSettingsSchema.prefault({}).describe(
    "How this sandbox hears the sound of the owner's computers, where their cards allow it: which model transcribes a listening session, in which language, whether it labels speakers, how long a session runs, and how long recorded sound is kept.",
);
