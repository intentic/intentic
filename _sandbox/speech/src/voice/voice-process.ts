import { createModelProcess } from "../model-process.js";
import type { SynthAsk, Synthesized, SynthSpec } from "./voice-synth.js";
import type { VoiceAsk } from "./voice-worker.js";

// The daemon's side of the voice process (voice-worker.ts). A process of its own, apart from dictation's, for the
// reasons that one has (speech-engine.ts: a loaded model's memory comes back reliably only on exit, sherpa-onnx's ONNX
// Runtime should not share an address space with OCR's, a native crash takes down only this) and one more: a reply
// being spoken and a phrase being heard never wait on each other. Started by the first sentence, stopped once idle
// (model-process.ts); the next sentence starts it again in a second or two.

export interface VoiceProcess {
    readonly say: (spec: SynthSpec, sentence: SynthAsk) => Promise<Synthesized>;
    // The model is in memory now, so its next sentence is spoken without a load first.
    readonly loaded: (model: string) => boolean;
    readonly close: () => void;
}

export const createVoiceProcess = (deps: { readonly log: (message: string) => void }): VoiceProcess => {
    const models = createModelProcess<VoiceAsk, Synthesized>(deps, { name: "voice", worker: new URL("./voice-worker", import.meta.url) });
    return {
        say: async (spec, sentence) => {
            const audio = await models.ask({ spec, sentence });
            models.holds(spec.model);
            return audio;
        },
        loaded: models.loaded,
        close: models.stop,
    };
};
