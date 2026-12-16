import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { useOperation } from "../../workbench/operations/operations";
import { useMessagesApi } from "./messagesApi";
import { tasksChanged } from "./useMessages";

/** A task's key among every contact's: its contact and the asking side's own id for it. */
export const taskKey = (task: Pick<S2sContactTask, `contact` | `requestId`>): string => `${task.contact}/${task.requestId}`;

export const useTaskDecision = (task: () => S2sContactTask) => {
    const api = useMessagesApi();
    const work = useOperation(() => `messages/task/${taskKey(task())}`);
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
