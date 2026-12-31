import type { PickerOption } from "@intentic/ui";
import { formatAge } from "@intentic/ui/format";
import { agentDisplayTitle, agentStandingMeta } from "../../agent-status/agentStatus-meta";
import { unregistered } from "../../agent-status/agentStatus-standing";
import { answeredAt } from "../../agent-status/answeredAt";
import { isSealed } from "../../agent-status/sealView";
import { agentById, type FleetAgent } from "../../fleet/useAgents-fleet";

// THE CHATS HERE A CONTACT'S MESSAGES CAN GO TO, as every place that names one draws it: its title, and how it stands.

// A chat another one started answers to that one, which is the one to give a message to.
const startedByChat = (agent: Pick<FleetAgent, `startedBy`>): boolean => agent.startedBy?.startsWith(`agent:`) === true;

/** The chats to pick from, the latest to have worked first: this sandbox's own, on the board, that the reader may read. */
export const chatsToPick = (fleet: readonly FleetAgent[]): FleetAgent[] =>
    fleet
        .filter((agent) => agent.sandboxId === undefined && agent.archivedAt === undefined && !unregistered(agent.status) && !isSealed(agent) && !startedByChat(agent))
        .toSorted((a, b) => answeredAt(b) - answeredAt(a));

export const chatOption = (agent: FleetAgent): PickerOption => ({
    value: agent.id,
    label: agentDisplayTitle(agent),
    icon: agentStandingMeta(agent).icon,
    description: formatAge(answeredAt(agent)),
});

/** A chat as a line names it: its title and how it stands, or, for one off the board or not the reader's to see, its id. */
export interface NamedChat {
    readonly id: string;
    readonly title: string;
    readonly standing: ReturnType<typeof agentStandingMeta> | undefined;
}
export const namedChat = (id: string): NamedChat => {
    const agent = agentById(id);
    return agent === undefined
        ? { id, title: id, standing: undefined }
        : { id, title: agentDisplayTitle(agent), standing: agentStandingMeta(agent) };
};
