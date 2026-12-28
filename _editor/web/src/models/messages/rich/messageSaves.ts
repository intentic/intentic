import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useOperations } from "../../../workbench/operations/operations";
import { saveAddress, saveBlob } from "../../../lib/files/saveBlob";
import { useMessagesApi } from "../messagesApi";
import { useMessageBytes } from "./messageBytes";

// A MESSAGE'S FILE SAVED TO THIS DEVICE, wherever it is pressed: its card, the page it opened as, the viewer over it, a
// recording's corner. One run in the ledger for each file, so a second press while the first is out starts nothing, and
// a file that could not be read says so on its message, or by a receipt to a reader who has gone on elsewhere. One that
// was saved says nothing: the browser shows it. The browser fetches it itself where the daemon hands it an address, so a
// film never passes through the page.

export const useSaveFile = (message: () => string) => {
    const bytes = useMessageBytes();
    const api = useMessagesApi();
    const saves = useOperations(() => `messages/save/${message()}`);
    const save = (name: string) => {
        const id = message();
        return saves.run(name, {
            what: t(`sandbox.messages.thread.download`, { name }),
            failed: t(`sandbox.messages.thread.downloadFailed`, { name }),
            quietWhen: () => true,
            task: async () => {
                const address = await api.savedFrom?.(id, name);
                if (address === undefined) {
                    saveBlob(await bytes.read(id, name), name);
                } else {
                    saveAddress(address, name);
                }
            },
        });
    };
    return {
        save,
        saving: (name: string): boolean => saves.at(name)?.state === `running`,
        /** Why the file pressed last was not saved. */
        failure: computed(() => {
            const last = saves.all.value.at(-1);
            return last?.state === `failed` ? last.failure : undefined;
        }),
    };
};
