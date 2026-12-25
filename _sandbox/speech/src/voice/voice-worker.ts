import { errorMessage } from "@intentic/base/errors";
import type { WorkerAnswerOf, WorkerAskOf } from "../model-process.js";
import { createSynthesizers, type SynthAsk, type Synthesized, type SynthSpec } from "./voice-synth.js";

// The voice process: forked by voice-process.ts, it holds the voice models in memory and speaks one sentence at a time,
// answered over IPC with structured-clone serialization so a sentence's samples cross as a Float32Array rather than JSON.

export interface VoiceAsk {
    readonly spec: SynthSpec;
    readonly sentence: SynthAsk;
}

const synthesizers = createSynthesizers();

const answer = async ({ id, spec, sentence }: WorkerAskOf<VoiceAsk>): Promise<WorkerAnswerOf<Synthesized>> => {
    try {
        const { samples, sampleRate } = await synthesizers.say(spec, sentence);
        return { id, ok: true, said: { samples, sampleRate } };
    } catch (error) {
        return { id, ok: false, message: errorMessage(error) };
    }
};

process.on("message", (ask: WorkerAskOf<VoiceAsk>) => {
    void answer(ask).then((reply) => process.send?.(reply));
});

// The daemon going away takes this process with it, rather than leaving its models' memory behind.
process.on("disconnect", () => process.exit(0));
