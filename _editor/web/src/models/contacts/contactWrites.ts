import type { S2sContact, S2sGrantsInput, S2sGrantsUpdate } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { S2S_CONTACTS } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { operationKey, useOperation } from "../../workbench/operations/operations";
import { contactWork } from "./contactWork";
import { useMessagesApi } from "./messagesApi";
import { contactsChanged, threadsChanged } from "./useMessages";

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
    // Out of every list from the press (contactWork.ts `leavingContacts`), so its end is said only when it failed: whoever
    // removed it has gone on to something else by then, and has already seen it go.
    const remove = (name: string) => {
        const id = contact();
        const sandbox = activeSandboxId.value;
        const listed = S2S_CONTACTS.of();
        // A removal the daemon made and whose answer was lost on the way is no failure. Asked only of the sandbox it was made on.
        const isGone = async (): Promise<boolean> =>
            activeSandboxId.value === sandbox &&
            (await api.contacts().then(
                ({ contacts }) => contacts.every((each) => each.id !== id),
                () => false,
            ));
        return work.run({
            what: t(`sandbox.contacts.contact.remove`),
            tag: `remove`,
            failed: t(`sandbox.contacts.contact.removeFailed`, { name }),
            quietWhen: () => true,
            task: async () => {
                try {
                    await api.removeContact(id);
                } catch (error) {
                    if (!(await isGone())) {
                        throw error;
                    }
                }
                // Taken out of the list as last read too, which nothing on screen may be reading again.
                queryClient.setQueryData<readonly S2sContact[]>(listed, (contacts) => contacts?.filter((each) => each.id !== id));
                await contactsChanged();
            },
        });
    };
    return {
        busy: work.busy,
        notice: work.failure,
        pending: computed(() => (work.busy.value ? work.progress.value : undefined)),
        accept: (grants: S2sGrantsInput) =>
            write(`accept`, t(`sandbox.contacts.requests.accept`), t(`sandbox.contacts.requests.acceptFailed`), (id) =>
                api.acceptContact(id, grants),
            ),
        block: () => write(`block`, t(`sandbox.contacts.requests.block`), t(`sandbox.contacts.requests.blockFailed`), api.blockContact),
        changeGrants: (grants: S2sGrantsUpdate) =>
            write(`grants`, t(`ui.action.save`), t(`sandbox.contacts.contact.saveFailed`), (id) => api.changeContact(id, { grants }), grants),
        trustKey: (fingerprint: string) =>
            write(`trust`, t(`sandbox.contacts.contact.trustKey`), t(`sandbox.contacts.contact.trustFailed`), (id) => api.trustKey(id, fingerprint)),
        remove,
        clearHistory: (ids: readonly string[]) =>
            work.run({
                what: t(`sandbox.contacts.info.clear`),
                failed: t(`sandbox.contacts.thread.deleteFailed`),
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

const requestWork = operationKey<{ id: string }>()((address: string) => `contacts/request/${address}`);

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
            what: t(`sandbox.contacts.add.send`),
            failed: t(`sandbox.contacts.add.failed`, { address: to }),
            task: async () => {
                const added = await api.addContact({ address: to, grants: {}, ...(said === `` ? {} : { note: said }) });
                await contactsChanged();
                return { id: added.id };
            },
        });
    };
    return { send, sending: work.busy, notice: work.failure, added: computed(() => work.value.value?.id) };
};
