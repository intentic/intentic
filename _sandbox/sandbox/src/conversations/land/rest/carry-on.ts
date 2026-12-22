import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { Services } from "../../../composition.js";
import { turnComing } from "../../actor/conversation-holdings.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";
import { holdsChildren, landTargetOf } from "../land-target.js";
import { landsLater, unlandable } from "./land-rest.js";

export type CarryOnDeps = Pick<Services, "agents" | "agentWorktrees" | "conversations" | "logger">;

/** How a resting parent's work is landed (land-by-hand.ts restingLand), handed in since that land calls this again above. */
export type RestingLand = (parent: IsolatedAgent) => Promise<LandResult>;

/**
 * WORK A PARENT TOOK IN WHILE IT RESTED goes on up from there. A parent's own turn lands what its children gave it as it
 * closes, and one that is woken by a child's report closes such a turn; one nobody wakes (a person pressed Land on its
 * child, or wrote to the child themselves) has no close to come, and is a child itself: held there, its work would wait
 * in a tray for a press nobody is asked for. So it lands where a turn of its own would have landed it, and so on up to an
 * agent that is at work or to the conversation at the top, whose card asks the owner. Not a parent whose last turn failed
 * or was stopped (land-rest.ts), nor into one that judges its children's work first. Never throws: the land that brought
 * this on went through, and one that breaks here stays on that parent's card.
 */
export const carryOn = async (services: CarryOnDeps, parentId: string, land: RestingLand): Promise<void> => {
    const parent = services.agents.entry(parentId);
    if (parent === undefined || !isIsolated(parent) || parent.archivedAt !== undefined) {
        return;
    }
    // A turn of its own, now or on its way with the child's report (child-report.ts owedReports), lands it as it closes.
    if (turnComing(services.conversations, parentId) || landsLater(services, parentId) || unlandable(services, parentId) !== undefined) {
        return;
    }
    try {
        const target = await landTargetOf(services, parent);
        if (target.kind === "main" ? target.ruled : holdsChildren(services.agents.entry(target.parent))) {
            return;
        }
        const landed = await land(parent);
        services.logger.info({ conversationId: parentId, landed: landed.landed, changed: landed.changed }, "agents: work a resting agent took from its child went on to the agent above it");
    } catch (error) {
        services.logger.warn({ err: error, conversationId: parentId }, "agents: work a resting agent took from its child could not go on, it waits on that agent's branch");
    }
};

/** The same for a child whose turn just settled, where its own land put its work into a parent nothing wakes for it. */
export const carryOnSettled = async (services: CarryOnDeps, childId: string, land: RestingLand): Promise<void> => {
    const child = services.agents.entry(childId);
    const into = child !== undefined && isIsolated(child) ? child.placement.landedInto : undefined;
    if (into !== undefined) {
        await carryOn(services, into, land);
    }
};
