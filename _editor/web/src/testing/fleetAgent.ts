import { NO_ATTENTION } from "../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../models/fleet/useAgents-fleet";

/** A landed fleet card, with whatever a test says of it over that. */
export const fleetAgent = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    title: `agent ${id}`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    ...over,
});

/** The same, started by another card's agent. */
export const childAgent = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { startedBy: `agent:${parent}`, ...over });

export const idsOf = (cards: readonly { readonly id: string }[] | undefined): string[] => (cards ?? []).map((card) => card.id);
