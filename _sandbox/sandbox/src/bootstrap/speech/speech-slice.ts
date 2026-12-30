import { createSpeech, type Speech } from "@intentic/speech/transcribe";
import { createVoice, type Voice } from "@intentic/speech/voice/voice";
import { composeSpokenReply } from "../../agent/models/spoken-reply.js";
import type { CompositionCore } from "../../composition.js";
import { voiceSeams } from "../../endpoints/connected/connected-speech.js";
import { createDictation, type Dictation } from "../../endpoints/connected/dictation.js";
import { shortOfMemory } from "../../runners/fleet-advice.js";
import { voicesFor } from "./conversation-voice.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { defineSlice } from "../../seams/slice.js";
import { statePath } from "../../state-paths.js";

export interface SpeechSlice {
    // Dictation, heard on this machine: the composer's microphone and Discord's calls (speech/transcribe.ts).
    readonly speech: Speech;
    // A phrase dictated into a message, on a model of the owner's connections where they chose one (endpoints/connected/dictation.ts).
    readonly dictation: Dictation;
    // Speaking replies aloud, on this machine or through the owner's own provider: the editor's player and Discord's
    // calls (speech/voice/voice.ts).
    readonly voice: Voice;
}

// Speech both ways, bound to the daemon logger so a CLI run's lifecycle is attributable from daemon.log. Each model it
// fetches or gives back is told to whoever lists them. main.ts stops both processes on its way out.
export const speechSlice = defineSlice<SpeechSlice>({
    build: ({ whole, workspace, logger }: Pick<CompositionCore, "whole" | "workspace" | "logger">) => {
        const cacheDir = statePath(workspace.root, ".intentic/local/cache/");
        const modelsMoved = (): void => publishRuntimeChange("local-models");
        return {
            speech: createSpeech({
                cacheDir,
                log: (message) => logger.info(`speech: ${message}`),
                modelsMoved,
                // What it loads on a guess, and how long it keeps an idle model, yield to this sandbox's room as the fleet reads it.
                short: () => shortOfMemory(whole().resources),
            }),
            dictation: createDictation(whole),
            // Settings, secrets and the spoken-reply job are read on every utterance, so a change is heard on the next one.
            voice: createVoice({
                cacheDir,
                log: (message) => logger.info(`voice: ${message}`),
                modelsMoved,
                settings: async () => (await whole().sandboxSettings.get()).voice,
                roleVoices: (conversationId) => voicesFor(whole(), conversationId),
                secret: async (name) => (await whole().secretRegistry()).find((secret) => secret.name === name)?.value,
                spokenReply: (ask) => composeSpokenReply(whole(), ask),
                ...voiceSeams(whole),
            }),
        };
    },
});
