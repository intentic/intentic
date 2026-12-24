import { errorMessage } from "@intentic/base/errors";
import type { ConnectedModel, VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { hearConnected } from "@intentic/speech/connected-hearing";
import { SPEECH_SAMPLE_RATE } from "@intentic/speech/wav";
import type { Services } from "../../composition.js";
import { connectedModelAt, connectionLists } from "./connected-model.js";
import { recordRequest } from "./request-spend.js";
import { serverOf } from "./connected-speech.js";

// Dictation on a model of the owner's connections (SandboxSettings.voice.dictation), beside the one on this machine
// (@intentic/speech transcribe.ts). Asked only for a phrase dictated into a message: the wake listener, Discord's calls
// and a listener on a computer's sound never reach here, since none of them says so on its stream (speech.routes.ts).
// Whatever stops it (the connection gone, the privacy shield, a provider that fails) leaves the phrase to this machine.

export interface Dictation {
    /** The phrase's words, or undefined where this sandbox's own model is to hear it. */
    readonly hear: (samples: Float32Array, locale: string | undefined) => Promise<string | undefined>;
    /** Where the owner's choice stands, for the settings page. */
    readonly view: () => Promise<Pick<VoicesView, "dictation">>;
}

// Long enough for a minute of speech on a busy provider, short enough that a dead one is given up on while the person
// still waits for the words.
const DEADLINE_MS = 20_000;
// Less speech than this is a cough or a click: not worth a request, and what a transcriber makes of it is invented.
const MIN_SAMPLES = SPEECH_SAMPLE_RATE / 4;

export const createDictation = (whole: () => Services): Dictation => {
    // Why the last phrase was not heard there, until one is.
    let failure: { readonly key: string; readonly message: string } | undefined;
    const keyOf = ({ provider, model }: ConnectedModel): string => `${provider}:${model}`;

    // Sound can't be read to be checked, so while the shield masks it stays here (privacy-egress.ts); trusting the
    // connection, or its being this machine's, lets it go. A policy that can't be read keeps it too.
    const kept = async (services: Services, provider: string): Promise<boolean> => {
        try {
            return (await services.privacyShield.decide({ provider, route: "sealed" })).verdict.kind === "mask";
        } catch (error) {
            services.logger.warn({ err: error }, "dictation: the privacy shield's policy could not be read, so sound stays here");
            return true;
        }
    };

    return {
        hear: async (samples, locale) => {
            const services = whole();
            const chosen = (await services.sandboxSettings.get()).voice.dictation;
            if (chosen === undefined || samples.length < MIN_SAMPLES || (await kept(services, chosen.provider))) {
                return undefined;
            }
            const at = await connectedModelAt(services, chosen.provider);
            if (at === undefined) {
                return undefined;
            }
            const from = Date.now();
            try {
                const { text, costUsd } = await hearConnected(serverOf(at), { samples, model: chosen.model, locale, signal: AbortSignal.timeout(DEADLINE_MS) });
                failure = undefined;
                void recordRequest(services, { ...chosen, job: "dictation", durationMs: Date.now() - from, costUsd });
                return text;
            } catch (error) {
                failure = { key: keyOf(chosen), message: errorMessage(error) };
                services.logger.warn({ err: error, model: chosen.model }, "dictation: the connection could not hear a phrase, so this sandbox does");
                return undefined;
            }
        },
        view: async () => {
            const services = whole();
            const chosen = (await services.sandboxSettings.get()).voice.dictation;
            if (chosen === undefined) {
                return {};
            }
            const at = await connectedModelAt(services, chosen.provider);
            const listed = at !== undefined && (await connectionLists(services, at, chosen.model, "transcription"));
            const state = !listed ? "gone" : (await kept(services, chosen.provider)) ? "kept" : "ready";
            const said = failure?.key === keyOf(chosen) ? { error: failure.message } : {};
            return { dictation: { provider: chosen.provider, model: chosen.model, label: at?.label ?? chosen.provider, state, ...said } };
        },
    };
};
