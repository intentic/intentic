import type { S2sGrantsInput, S2sGrantsUpdate } from "@intentic/sandbox-contract/schemas/s2s";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { operationKey, useOperation } from "../../workbench/operations/operations";
import { useMessagesApi } from "./messagesApi";
import { contactsChanged, threadsChanged } from "./useMessages";

// A request can turn into an accepted contact under an open pane. All its writes hold the same key, including
// the grant patch the reader should see until the contact query catches up.
export const contactWork = operationKey<void, NoticeModel, S2sGrantsUpdate>()((id: string) => `messages/contact/${id}`);

export const useContactWrite = (contact: () => string) => {
    const api = useMessagesApi();
    const work = useOperation(() => contactWork(contact()));
    const write = (tag: string, what: string, failed: string, send: (id: string) => Promise<unknown>, grants?: S2sGrantsUpdate) => {
        const id = contact();
        return work.run({
            what,
            tag,
            failed,
            ...(grants === undefined ? {} : { progress: grants }),
            task: async () => {
                await send(id);
                await contactsChanged();
            },
        });
    };
    return {
        busy: work.busy,
        notice: work.failure,
        pending: computed(() => (work.busy.value ? work.progress.value : undefined)),
        accept: (grants: S2sGrantsInput) =>
            write(`accept`, t(`sandbox.messages.requests.accept`), t(`sandbox.messages.requests.acceptFailed`), (id) =>
                api.acceptContact(id, grants),
            ),
        block: () => write(`block`, t(`sandbox.messages.requests.block`), t(`sandbox.messages.requests.blockFailed`), api.blockContact),
        changeGrants: (grants: S2sGrantsUpdate) =>
            write(`grants`, t(`ui.action.save`), t(`sandbox.messages.contacts.saveFailed`), (id) => api.changeContact(id, { grants }), grants),
        trustKey: (fingerprint: string) =>
            write(`trust`, t(`sandbox.messages.contacts.trustKey`), t(`sandbox.messages.contacts.trustFailed`), (id) =>
                api.trustKey(id, fingerprint),
            ),
        remove: () => write(`remove`, t(`sandbox.messages.contacts.remove`), t(`sandbox.messages.contacts.removeFailed`), api.removeContact),
        clearHistory: (ids: readonly string[]) =>
            work.run({
                what: t(`sandbox.messages.info.clear`),
                failed: t(`sandbox.messages.thread.deleteFailed`),
                task: async () => {
                    const results = await Promise.allSettled(ids.map((id) => api.deleteThread(id)));
                    await threadsChanged();
                    const failure = results.find((result) => result.status === `rejected`);
                    if (failure !== undefined) {
                        throw failure.reason;
                    }
                },
            }),
    };
};

const requestWork = operationKey<{ id: string }>()((address: string) => `messages/request/${address}`);

// The request box disappears when the refreshed contact list arrives. The pane observes the id the ledger
// returns, and the ledger refreshes the contacts even if the whole pane has closed.
export const useContactRequest = (address: () => string | undefined) => {
    const api = useMessagesApi();
    const work = useOperation(() => requestWork(address() ?? ``));
    const send = (note: string) => {
        const to = address();
        if (to === undefined) {
            return;
        }
        const said = note.trim();
        return work.run({
            what: t(`sandbox.messages.add.send`),
            failed: t(`sandbox.messages.add.failed`, { address: to }),
            task: async () => {
                const added = await api.addContact({ address: to, grants: {}, ...(said === `` ? {} : { note: said }) });
                await contactsChanged();
                return { id: added.id };
            },
        });
    };
    return { send, sending: work.busy, notice: work.failure, added: computed(() => work.value.value?.id) };
};
