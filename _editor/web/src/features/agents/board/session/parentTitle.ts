import { computed, type ComputedRef } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { otherFleet } from "../../../../models/fleet/fleetScope";
import { useAgents } from "../../../../models/fleet/useAgents";

// What the conversation that started a card's is called. Read live, so a parent renamed mid-run is renamed here too; its id
// when no roster the board reads holds it (archived before the archive was first opened).
export const useParentTitle = (parent: () => string | undefined, sandboxId: () => string | undefined): ComputedRef<string | undefined> => {
    const { agentById } = useAgents();
    return computed(() => {
        const id = parent();
        const box = sandboxId();
        if (id === undefined) {
            return undefined;
        }
        const found = box === undefined ? agentById(id) : otherFleet.value.find((agent) => agent.sandboxId === box && agent.id === id);
        return found === undefined ? id : agentDisplayTitle(found);
    });
};
