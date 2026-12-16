import type { DropTaken } from "@intentic/sandbox-contract/schemas/account-routes";
import type { S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { operationKey, useOperation } from "../../workbench/operations/operations";
import { useMessagesApi } from "./messagesApi";
import { identityChanged, threadsChanged } from "./useMessages";

const taking = operationKey<DropTaken>()((message: string) => `messages/take/${message}`);
const accepting = operationKey<void>()((message: string) => `messages/attestation/${message}`);
const vouching = operationKey<void>()((contact: string, asking: boolean) => `messages/${asking ? `ask-vouch` : `vouch`}/${contact}`);

export const useTakeFiles = (message: () => string) => {
    const api = useMessagesApi();
    const work = useOperation(() => taking(message()));
    const done = (taken: DropTaken) => t(`sandbox.messages.take.taken`, { folder: taken.dest, files: taken.files.join(`, `) });
    const take = (dest: string) => {
        const id = message();
        return work.run({
            what: t(`sandbox.messages.take.take`),
            failed: t(`sandbox.messages.take.failed`),
            progress: dest,
            done,
            task: async () => {
                const taken = await api.take(id, { dest });
                void threadsChanged();
                return taken;
            },
        });
    };
    return {
        take,
        busy: work.busy,
        destination: work.progress,
        outcome: computed(() => (work.value.value === undefined ? work.failure.value : { tone: `success` as const, title: done(work.value.value) })),
    };
};

export const useAcceptAttestation = (message: () => string) => {
    const api = useMessagesApi();
    const work = useOperation(() => accepting(message()));
    const add = () => {
        const id = message();
        return work.run({
            what: t(`sandbox.messages.attestations.addToIdentity`),
            failed: t(`sandbox.messages.attestations.addFailed`),
            task: async () => {
                await api.acceptAttestation(id);
                await identityChanged();
            },
        });
    };
    return { add, adding: work.busy, notice: work.failure };
};

// A contact's vouch may be issued from its Info pane or in reply to a message. The two forms share the press.
export const useVouch = (contact: () => string | undefined, asking: boolean) => {
    const work = useOperation(() => vouching(contact() ?? ``, asking));
    const send = (task: () => Promise<S2sMessageSendOutcome>, name: string) =>
        work.run({
            what: asking ? t(`sandbox.messages.attestations.send`) : t(`sandbox.messages.attestations.sign`),
            failed: asking ? t(`sandbox.messages.attestations.askFailed`, { name }) : t(`sandbox.messages.attestations.vouchFailed`, { name }),
            task: async () => {
                const outcome = await task();
                await threadsChanged();
                if (outcome.state === `refused`) {
                    throw new Error(outcome.reason);
                }
            },
        });
    return { send, sending: work.busy, notice: work.failure, sent: computed(() => work.operation.value?.state === `done`) };
};
