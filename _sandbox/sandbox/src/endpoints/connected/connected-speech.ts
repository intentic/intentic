import type { VoiceServer } from "@intentic/speech/voice/connected-voice";
import type { VoiceConnection, VoiceDeps, VoiceSpend } from "@intentic/speech/voice/voice";
import type { Services } from "../../composition.js";
import { type ConnectedModelAt, type ConnectedModelDeps, connectedModelAt, connectionLists } from "./connected-model.js";
import { endpointHeaders, versionedBase } from "../endpoint-config.js";
import { localTolerantFetch } from "../../system/tls/local-tls.js";
import { priceOfAll, recordRequest } from "./request-spend.js";

// What the voice (@intentic/speech voice/voice.ts) needs of this sandbox to speak on a model of its connections: where the
// model is and which voices it has, whether the text may be read by its provider, and where what it cost is written.

/** Where a connection is asked for sound, either way. */
export const serverOf = ({ label, config }: ConnectedModelAt): VoiceServer => ({
    label,
    base: versionedBase(config.baseUrl),
    headers: endpointHeaders(config),
    fetch: localTolerantFetch,
});

const voiceConnection = async (services: ConnectedModelDeps, { provider, model }: { readonly provider: string; readonly model: string }): Promise<VoiceConnection | undefined> => {
    const at = await connectedModelAt(services, provider);
    if (at === undefined) {
        return undefined;
    }
    const [listed, voices] = await Promise.all([
        connectionLists(services, at, model, "speech"),
        // allow(silent-catch): a connection that can't say which voices it has is asked for the one every such server knows.
        services.endpointModels.voices(at.id, at.config, model).catch((): readonly string[] => []),
    ]);
    return { server: serverOf(at), listed, voices };
};

// Priced after the fact and never awaited by whoever is listening.
const recordSpoken = async (services: Services, { provider, model, conversationId, durationMs, generations }: VoiceSpend): Promise<void> => {
    const at = await connectedModelAt(services, provider);
    const costUsd = at === undefined ? undefined : await priceOfAll(at.config, generations, { log: (message) => services.logger.info(`voice: ${message}`) });
    await recordRequest(services, { provider, model, job: "speech", conversationId, durationMs, costUsd });
};

/** The voice's seams onto this sandbox's connections, privacy shield and ledger. */
export const voiceSeams = (whole: () => Services): Pick<VoiceDeps, "connection" | "mayLeave" | "spent"> => ({
    connection: (named) => voiceConnection(whole(), named),
    mayLeave: ({ provider, text, conversationId }) => whole().privacyShield.mayGoAsIs({ provider, conversationId, protocol: "speech", what: { text } }),
    spent: (spend) => {
        const services = whole();
        recordSpoken(services, spend).catch((error: unknown) => services.logger.warn({ err: error }, "voice: what it cost could not be recorded"));
    },
});
