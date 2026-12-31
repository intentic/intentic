import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { useOperation } from "../../workbench/operations/operations";
import { useMessagesApi } from "./messagesApi";
import { tasksChanged } from "./useMessages";

export const useTaskDecision = (task: () => S2sContactTask) => {
    const api = useMessagesApi();
    const work = useOperation(() => `contacts/task/${task().contact}/${task().requestId}`);
    const decide = async (approve: boolean): Promise<boolean> => {
        const { contact, requestId } = task();
        const result = await work.run({
            what: approve ? t(`sandbox.contacts.tasks.allow`) : t(`sandbox.contacts.tasks.decline`),
            failed: approve ? t(`sandbox.contacts.tasks.allowFailed`) : t(`sandbox.contacts.tasks.declineFailed`),
            task: async () => {
                await api.decideTask(contact, requestId, approve);
                await tasksChanged();
            },
        });
        return result?.state === `done`;
    };
    return { deciding: work.busy, notice: work.failure, decide };
};
