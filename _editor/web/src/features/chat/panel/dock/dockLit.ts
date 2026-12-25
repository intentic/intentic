import { leftOpenCouldDo, leftOpenForYou } from "@intentic/sandbox-contract/schemas/agents";
import { computed, type ComputedRef } from "vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { useAskDock } from "../asks/askDock";
import { isAnswered, leftAnswer } from "../leftOpen/leftAnswers";

/**
 * Whether a line of the dock that is not an ask may light its press. One bright press to a surface, and while the agent
 * waits on the reader for something, or its last turn asked them something, that is the ask's, and once they have picked
 * among what it offers it is the send's: a land, a commit or a push beside it stays a plain press.
 */
export const useDockLit = (agent: () => FleetAgent): ComputedRef<boolean> => {
    const dock = useAskDock();
    return computed(() => {
        const { id, leftOpen } = agent();
        const picked = leftOpenCouldDo(leftOpen).some((item) => isAnswered(leftAnswer(id, item)));
        return (dock?.asks.value.length ?? 0) === 0 && leftOpenForYou(leftOpen).length === 0 && !picked;
    });
};
