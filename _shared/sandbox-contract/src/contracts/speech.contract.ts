import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { SpeechModelsViewSchema, SpeechStatusSchema, SpeechWakeClaimSchema, SpeechWakeGrantSchema } from "../schemas/speech.js";
import { VoicesViewSchema } from "../schemas/voice.js";

// Dictation's model and the voices a sandbox speaks with. What is heard and said is audio, and stays on raw routes:
// `POST /speech/transcribe`, `POST /speech/say` and the two sockets.
// Arming the dictation model is a read any tier makes; dictating is writing a message, the collaborator's grant.
const LanguageSchema = z.object({
    lang: z.string().optional().describe("The language to be heard, as a locale (`en`, `pl-PL`). Absent means the model that detects it."),
});

export const speechContract = {
    status: procedure
        .route({
            method: "GET",
            path: "/speech/status",
            summary: "Whether speech can be heard here yet",
            description:
                "Where the speech model for a language stands: on disk, being fetched, or in memory. Asking about one that is absent starts fetching it.",
        })
        .meta({ guest: true })
        .input(LanguageSchema)
        .output(SpeechStatusSchema),
    prepare: procedure
        .route({
            method: "POST",
            path: "/speech/prepare",
            inputStructure: "detailed",
            summary: "Get the speech model ready ahead of a phrase",
            description:
                "Fetches and loads the model in the background, so the first phrase does not wait for it. It is a hint: while memory is short nothing is loaded, and the answer says where the model stands.",
        })
        .meta({ guest: true })
        .input(z.object({ query: LanguageSchema }))
        .output(SpeechStatusSchema),
    voices: procedure
        .route({
            method: "GET",
            path: "/speech/voices",
            summary: "The voices this sandbox can speak with",
            description: "Each voice with its languages and whether its model is installed, and which one speaks a language nobody chose a voice for.",
        })
        .meta({ guest: true })
        .output(VoicesViewSchema),
    models: procedure
        .route({
            method: "GET",
            path: "/speech/models",
            summary: "The speech models this sandbox runs itself",
            description: "What hears and what speaks on this machine: each model with its languages, its size and whether it is on disk. Asking fetches nothing.",
        })
        .output(SpeechModelsViewSchema),
    // The way back from a download, like a local model's: the next phrase or reply that needs it fetches it again.
    removeModel: procedure
        .route({
            method: "POST",
            path: "/speech/models/remove",
            summary: "Delete a speech model's download",
            description:
                "Deletes one downloaded speech model from the workspace cache, stopping a download still running. Refused while it is hearing or speaking, and for a model that came with the image. It is downloaded again the next time it is needed. Answers with the list as it now stands.",
        })
        .input(z.object({ model: z.string().min(1) }))
        .output(SpeechModelsViewSchema),
    // What a claimed wake opens is a turn, so the collaborator's.
    claimWake: procedure
        .route({
            method: "POST",
            path: "/speech/wake",
            summary: "Claim a wake word this device heard",
            description:
                "Several of a person's devices can hear them say an agent's name at once. The first to claim it acts on it; the others are told no for a few seconds and stand down.",
        })
        .meta({ floor: "collaborator" })
        .input(SpeechWakeClaimSchema)
        .output(SpeechWakeGrantSchema),
};
