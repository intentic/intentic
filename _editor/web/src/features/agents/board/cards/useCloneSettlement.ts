import { sandboxScopeGuard } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { agentWork, settleAgentClone } from "../../../../models/fleet/agentActions";
import { useOperations } from "../../../../workbench/operations/operations";

// Fold and Adopt change the same checkout. They share its key even if a refresh replaced the card.
export const useCloneSettlement = (agent: () => string, refresh: () => Promise<unknown>, write = settleAgentClone) => {
    const work = useOperations(() => `${agentWork(agent())}/clone`);
    const failed = computed(() => work.all.value.at(-1)?.failure);
    const pending = (dir: string) => work.at(dir)?.state === `running`;
    const settle = (dir: string, action: `fold` | `adopt`, commits: number | undefined, what: string) => {
        const id = agent();
        const current = sandboxScopeGuard();
        return work.run(dir, {
            what,
            tag: action,
            failed: t(`agents.cardReach.settleFailed`, { dir }),
            task: async () => {
                await write(id, dir, action, action === `fold` ? commits : undefined);
                if (current()) {
                    await refresh();
                }
            },
        });
    };
    return { busy: work.busy, failed, settle, pending };
};
