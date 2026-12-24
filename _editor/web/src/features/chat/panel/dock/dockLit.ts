import { leftOpenForYou } from "@intentic/sandbox-contract/schemas/agents";
import { computed, type ComputedRef } from "vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { useAskDock } from "../asks/askDock";

/**
 * Whether a line of the dock that is not an ask may light its press. One bright press to a surface, and while the agent
 * waits on the reader for something, or its last turn asked them something, that is the ask's: a land, a commit or a
 * push beside it stays a plain press.
 */
export const useDockLit = (agent: () => FleetAgent): ComputedRef<boolean> => {
    const dock = useAskDock();
    return computed(() => (dock?.asks.value.length ?? 0) === 0 && leftOpenForYou(agent().leftOpen).length === 0);
};
