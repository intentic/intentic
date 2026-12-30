import { z } from "zod";
import { endpointIdOf } from "../models/agent-catalog.js";
import { WakeWordSchema } from "./speech.js";

// Speaking a reply aloud: which voices a sandbox can speak with, which one speaks a language, and the live wire the
// editor plays speech over. The daemon's engine is src/speech/voice; the editor's half is
// _editor/web/src/features/chat/voice. Dictation, the other direction, is schemas/speech.ts.

// Where a voice is made. `kokoro` and `piper` run on this sandbox's own CPU (sherpa-onnx, the runtime dictation already
// loads), so nothing leaves it; `connected` is a model on one of the sandbox's own connections (an endpoint: OpenRouter,
// OpenAI, a server of the owner's), and the rest are speech services asked with an API key of their own.
export const VoiceEngineSchema = z.enum(["kokoro", "piper", "connected", "elevenlabs", "cartesia", "deepgram"]);
export type VoiceEngine = z.infer<typeof VoiceEngineSchema>;

export const CloudVoiceProviderSchema = z.enum(["elevenlabs", "cartesia", "deepgram"]);
export type CloudVoiceProvider = z.infer<typeof CloudVoiceProviderSchema>;

export const isCloudVoiceEngine = (engine: VoiceEngine): engine is CloudVoiceProvider => CloudVoiceProviderSchema.safeParse(engine).success;

// A voice, as `<engine>/<name>`: `kokoro/af_heart`, `piper/pl_PL-gosia-medium`, `elevenlabs/<voice id>`. One string so a
// setting, a preview and a log line all name a voice the same way. The connection has the one id, CONNECTED_VOICE: its
// servers name voices any way they like ("Monkey King", `cs-CZ-Grant:MAI-Voice-2.1`), so the name stays in the setting.
export const VOICE_ID = /^(kokoro|piper|connected|elevenlabs|cartesia|deepgram)\/[\w.-]+$/u;
export const VoiceIdSchema = z.string().regex(VOICE_ID);
export type VoiceId = z.infer<typeof VoiceIdSchema>;

/** The connection's voice, whichever model and voice the settings name. */
export const CONNECTED_VOICE: VoiceId = "connected/default";

export const voiceEngineOf = (id: VoiceId): VoiceEngine => VoiceEngineSchema.parse(id.slice(0, id.indexOf("/")));
export const voiceNameOf = (id: VoiceId): string => id.slice(id.indexOf("/") + 1);

// A language as an ISO 639-1 primary subtag, lowercased: `en`, `pl`. Regional voices (British English, Brazilian
// Portuguese) are voices of the one language, chosen like any other.
export const VoiceLanguageSchema = z.string().regex(/^[a-z]{2,3}$/u);

// A provider the owner connected for speaking: its key stays in the sandbox's secrets, named here.
export const CloudVoiceSchema = z.object({
    provider: CloudVoiceProviderSchema.describe("Which provider speaks."),
    secret: z.string().min(1).describe("The stored secret holding its API key, by name, as the Secrets page lists it."),
    model: z.string().default("").describe("Which of its models speaks. Empty takes its fast default, the one made for conversation."),
    voice: z.string().default("").describe("Which of its voices, by the provider's own voice id. Empty takes a default that speaks the language."),
});
export type CloudVoice = z.infer<typeof CloudVoiceSchema>;

// A model on one of this sandbox's connections (an `endpoint` card, or a server it runs itself), named as a model choice
// names one, for the jobs that are not a turn: speaking and hearing. Its key and address stay on the card.
export const ConnectedModelSchema = z.object({
    provider: z
        .string()
        .refine((provider) => endpointIdOf(provider) !== undefined, "not a connection of this sandbox")
        .describe("Which connection, as `endpoint/<its name>`."),
    model: z.string().min(1).describe("Which of its models, by the id the connection lists it under."),
});
export type ConnectedModel = z.infer<typeof ConnectedModelSchema>;

export const ConnectedVoiceSchema = ConnectedModelSchema.extend({
    voice: z.string().default("").describe("Which of the model's voices, by the name its provider gives it. Empty takes the first it lists."),
});
export type ConnectedVoice = z.infer<typeof ConnectedVoiceSchema>;

// A voice picked for each language; one left out is somebody else's to choose.
export const VoicePicksSchema = z.record(VoiceLanguageSchema, VoiceIdSchema);
export type VoicePicks = z.infer<typeof VoicePicksSchema>;

// The sandbox's speaking choices (SandboxSettings.voice). A role may pick voices of its own over these (roles.ts `voices`).
export const VoiceSettingsSchema = z.object({
    replies: z
        .boolean()
        .default(true)
        .describe(
            "When you talk to the agent hands-free, have it answer out loud: a few spoken sentences saying what it did and what it needs from you, while the full reply stays on screen.",
        ),
    interrupt: z
        .boolean()
        .default(false)
        .describe(
            "Stop speaking the moment you start talking over it. Off, the microphone rests while a reply is spoken, which is the safe choice on speakers: a voice the browser fails to cancel would otherwise be heard as yours.",
        ),
    speed: z.number().min(0.5).max(2).default(1).describe("How fast it speaks, 1 being the voice's own pace."),
    voices: VoicePicksSchema.default({})
        .describe(
            "Which voice speaks each language, where you picked one. A language left out is spoken by the connected provider when there is one, and otherwise by its default on this sandbox: Kokoro for the eight languages it speaks, Piper for the rest.",
        ),
    cloud: CloudVoiceSchema.optional().describe(
        "A speech provider of your own, used for every language it speaks unless you picked a voice on this sandbox for it. Its key is a stored secret; text it speaks leaves the sandbox for that provider.",
    ),
    connection: ConnectedVoiceSchema.optional().describe(
        "A speech model on one of this sandbox's connections (OpenRouter, OpenAI, a server of your own), used for every language unless you picked a voice on this sandbox for it. Text it speaks leaves the sandbox for that connection. Set instead of `cloud`; with both, this one speaks.",
    ),
    dictation: ConnectedModelSchema.optional().describe(
        "A model on one of this sandbox's connections that writes down what you dictate into a message. Without one, and always for the name you call a role by, a model on this sandbox does, and the sound stays here.",
    ),
});

// The settings' `voice` field, described here so settings.ts holds one line for it, as it does `audio` and `camera`.
// Read by the daemon's voice engine on every utterance, so a change is heard on the next one.
export const voiceSetting = VoiceSettingsSchema.prefault({}).describe(
    "How the agent's replies are spoken aloud: whether a hands-free conversation is answered out loud, which voice speaks each language, and a speech provider of your own if you connected one.",
);
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;
// As the routes serve it: `wake`, the one name the whole sandbox answered to before roles had names of their own
// (2026-12-30), for an editor tab already open, which reads it as it listens and stops on a settings object without it.
// Read only: a save naming it changes nothing.
export const servedVoiceSetting = VoiceSettingsSchema.extend({
    wake: z
        .object({ word: WakeWordSchema })
        .optional()
        .describe("The first name a role answers to, as clients from before 2026-12-30 read it. Set `wakeWord` on the role instead."),
})
    .prefault({})
    .describe("How the agent's replies are spoken aloud, as `voice` keeps it.");

// One voice the sandbox can speak with, as the settings page lists it.
export const VoiceInfoSchema = z.object({
    id: VoiceIdSchema,
    label: z.string().describe("Its name as a person would say it."),
    languages: z.array(VoiceLanguageSchema).describe("What it speaks; a regional voice lists its language."),
    accent: z.string().optional().describe("The region it sounds from, where the language has several (US, GB, BR)."),
    gender: z.enum(["female", "male"]).optional(),
    // The download a local voice's model costs, the first time anything asks it to speak; shared by every voice of
    // one model (Kokoro's 54 voices are one download).
    model: z.string().optional().describe("The model a local voice lives in."),
    bytes: z.number().optional().describe("How much that model downloads, the first time it speaks."),
    installed: z.boolean().optional().describe("Its model is on this sandbox already."),
});
export type VoiceInfo = z.infer<typeof VoiceInfoSchema>;

// GET /speech/voices: everything the settings page needs to choose.
export const VoicesViewSchema = z.object({
    voices: z.array(VoiceInfoSchema),
    // The local default for every language a local voice speaks; what speaks a language nobody chose for.
    defaults: z.record(VoiceLanguageSchema, VoiceIdSchema),
    cloud: z
        .object({
            provider: CloudVoiceProviderSchema,
            ready: z.boolean().describe("Its secret resolves, so it can be asked."),
            languages: z.array(VoiceLanguageSchema).describe("What it speaks; any other language falls back to this sandbox's voices."),
        })
        .optional(),
    connection: ConnectedModelSchema.extend({
        label: z.string().describe("The connection by the name it is listed under."),
        ready: z.boolean().describe("The connection is still here and lists the model, so it can be asked."),
        voices: z.array(z.string()).describe("The voices the connection publishes for the model; empty when it publishes none."),
    }).optional(),
    dictation: ConnectedModelSchema.extend({
        label: z.string().describe("The connection by the name it is listed under."),
        state: z
            .enum(["ready", "gone", "kept"])
            .describe(
                "`ready`: it writes down what is dictated. `gone`: the connection was removed or no longer lists the model. `kept`: the privacy shield is on and can't read sound, so this sandbox's own model does it until the connection is trusted.",
            ),
        error: z.string().optional().describe("Why the last phrase was written down on this sandbox instead; absent once one was heard there again."),
    }).optional(),
    provisioned: z.boolean().describe("This sandbox can run speech synthesis at all."),
});
export type VoicesView = z.infer<typeof VoicesViewSchema>;

// Where the voice that speaks a phrase stands: its model on disk, still on its way, or a provider's.
export const VoiceStatusSchema = z.object({
    voice: VoiceIdSchema,
    model: z.enum(["ready", "downloading", "absent", "failed", "cloud"]),
    received: z.number().optional().describe("Bytes of the model fetched so far, while it downloads."),
    total: z.number().optional().describe("The model's whole download, while it downloads."),
    error: z.string().optional(),
});
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;

// What a text is, so the daemon knows how to say it:
// - `plain`: words to say as they are (a preview, a question card read out, Discord).
// - `read`: a written reply read aloud whole: code is announced rather than spelled, tables and links shortened.
// - `reply`: a written reply turned into a few spoken sentences first (the `spoken-reply` job, or its first lines when
//   no model is set for it); the words chosen come back as `spoken` before they are heard.
export const SpeakAsSchema = z.enum(["plain", "read", "reply"]);
export type SpeakAs = z.infer<typeof SpeakAsSchema>;

// The longest text one utterance takes: a long reply read whole, with headroom.
export const MAX_SPOKEN_TEXT = 40_000;

// GET /speech/say, a WebSocket (one per player, many utterances): `say` opens utterance `id`, `stop` ends it (and the
// audio still queued for it is dropped). The daemon answers, per utterance, `status` while its voice's model is on
// its way, `spoken` with the words chosen (always for `reply`, so they can be shown), then pairs of `audio` (a JSON
// header) and one binary frame of that many mono s16le samples, then `done`. Utterances are spoken one at a time, in
// the order they were asked.
export const VoiceClientMessageSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("say"),
        id: z.number(),
        text: z.string().min(1).max(MAX_SPOKEN_TEXT),
        as: SpeakAsSchema.default("plain"),
        lang: z.string().optional().describe("The reader's language, a hint: the text's own language decides when it can be told."),
        voice: VoiceIdSchema.optional().describe("Speak with this voice whatever the settings say: a preview."),
        asked: z.string().max(4000).optional().describe("For `reply`: what the person asked, so the spoken answer can be in their language."),
        conversationId: z
            .string()
            .optional()
            .describe("The conversation it speaks for: its role's voice says it, and only the providers allowed to read that conversation."),
    }),
    z.object({ type: z.literal("stop"), id: z.number() }),
]);
export type VoiceClientMessage = z.infer<typeof VoiceClientMessageSchema>;

export const VoiceServerMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("status"), id: z.number(), status: VoiceStatusSchema }),
    z.object({
        type: z.literal("spoken"),
        id: z.number(),
        text: z.string().describe("The words about to be said."),
        lang: VoiceLanguageSchema,
        voice: VoiceIdSchema,
    }),
    z.object({
        type: z.literal("audio"),
        id: z.number(),
        sampleRate: z.number(),
        samples: z.number().describe("How many mono samples the binary frame right after this one holds, as s16le or once decoded."),
        codec: z
            .literal("opus")
            .optional()
            .describe(
                "Absent: the frame is s16le PCM. `opus`, only for a socket opened with `codec=opus`: the frame is the chunk's Opus packets, each a big-endian 16-bit length then the packet (opusPackets), one Opus stream per utterance and sample rate.",
            ),
    }),
    z.object({ type: z.literal("done"), id: z.number() }),
    z.object({
        type: z.literal("notice"),
        id: z.number(),
        message: z.string().describe("Something worth saying that did not stop it: a provider that failed, so this sandbox's voice spoke instead."),
    }),
    z.object({ type: z.literal("error"), id: z.number().optional(), message: z.string() }),
]);
export type VoiceServerMessage = z.infer<typeof VoiceServerMessageSchema>;

// Opus on the voice sockets, for a client that asks with `codec=opus` where the daemon's /events hello names it among
// `voiceCodecs`: about a tenth of PCM's bytes (24 kbit/s for 16 kHz speech against 256, 33 for 24 kHz against 384).
// `/speech/stream` takes one 20 ms packet per binary frame; `/speech/say` sends each chunk's packets in one frame, framed
// by these two. A client that asks nothing is sent PCM, and an older daemon that ignores the ask sends PCM too.

/** Packets as one frame: each a big-endian 16-bit length, then the packet. */
export const framedOpus = (packets: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
    const frame = new Uint8Array(packets.reduce((total, packet) => total + 2 + packet.byteLength, 0));
    const view = new DataView(frame.buffer);
    let at = 0;
    for (const packet of packets) {
        view.setUint16(at, packet.byteLength);
        frame.set(packet, at + 2);
        at += 2 + packet.byteLength;
    }
    return frame;
};

/** The packets of a frame framedOpus made; a frame cut short ends at its last whole packet. */
export const opusPackets = (frame: Uint8Array): Uint8Array[] => {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const packets: Uint8Array[] = [];
    for (let at = 0; at + 2 <= frame.byteLength;) {
        const length = view.getUint16(at);
        if (at + 2 + length > frame.byteLength) {
            break;
        }
        packets.push(frame.subarray(at + 2, at + 2 + length));
        at += 2 + length;
    }
    return packets;
};
