import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { useOperation } from "../../workbench/operations/operations";
import { useMessagesApi } from "./messagesApi";
import { tasksChanged } from "./useMessages";

export const useTaskDecision = (task: () => S2sContactTask) => {
    const api = useMessagesApi();
    const work = useOperation(() => `messages/task/${task().contact}/${task().requestId}`);
    const decide = async (approve: boolean): Promise<boolean> => {
        const { contact, requestId } = task();
        const result = await work.run({
            what: approve ? t(`sandbox.messages.tasks.allow`) : t(`sandbox.messages.tasks.decline`),
            failed: approve ? t(`sandbox.messages.tasks.allowFailed`) : t(`sandbox.messages.tasks.declineFailed`),
            task: async () => {
                await api.decideTask(contact, requestId, approve);
                await tasksChanged();
            },
        });
        return result?.state === `done`;
    };
    return { deciding: work.busy, notice: work.failure, decide };
};
