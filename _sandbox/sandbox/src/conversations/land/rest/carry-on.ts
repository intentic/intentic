import { supervising } from "@intentic/sandbox-contract/models/agent-standing";
import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { Services } from "../../../composition.js";
import { turnComing } from "../../actor/conversation-holdings.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";
import { subagentCountsOf } from "../../actor/subagent-roster.js";
import { holdsChildren, landTargetOf, type LandTarget } from "../land-target.js";
import { resolveConflictNow } from "../settle/resolve-conflict.js";
import { decideLanding, performLandingWrites, resolvesAtOnce } from "../turn-landing.js";
import { landsLater, unlandable } from "./land-rest.js";

export type CarryOnDeps = Pick<
    Services,
    "agents" | "agentWorktrees" | "conversations" | "logger" | "sandboxSettings" | "activity" | "ruleFirings" | "auth" | "members" | "ownerEmail" | "turns"
>;

// Whether something it started is still at work and will report to it: the family lands once, with the turn those reports
// bring, which puts together what they each did (lands-itself.ts).
const familyAtWork = ({ conversations }: CarryOnDeps, id: string): boolean =>
    supervising({ scriptRuns: conversations.state(id)?.scriptRuns, subagents: subagentCountsOf(conversations, id) });

// Whether what a resting parent holds goes on without a press: into the agent above it, unless that one judges its
// children's work first, and into the main tree as the rules say of any finished work.
const goesUp = async (services: CarryOnDeps, parent: IsolatedAgent, target: LandTarget): Promise<boolean> => {
    if (target.kind === "parent") {
        return !holdsChildren(services.agents.entry(target.parent));
    }
    if (!target.ruled) {
        return true;
    }
    if (familyAtWork(services, parent.id)) {
        return false;
    }
    const span = parent.placement.repos.map(({ repo, base, landedTip }) => ({ repo, from: landedTip ?? base, dir: services.agentWorktrees.worktreeDir(parent.id, repo) }));
    const decision = await decideLanding(services, target, parent, undefined, span);
    performLandingWrites(services, parent.id, decision.writes);
    return decision.mode === "check";
};

/** How a resting parent's work is landed (land-by-hand.ts restingLand), handed in since that land calls this again above. */
export type RestingLand = (parent: IsolatedAgent) => Promise<LandResult>;

/**
 * WORK A PARENT TOOK IN WHILE IT RESTED goes on up from there. A parent's own turn lands what its children gave it as it
 * closes, and one that is woken by a child's report closes such a turn; one nobody wakes (a person pressed Land on its
 * child, or wrote to the child themselves) has no close to come, and is a child itself: held there, its work would wait
 * in a tray for a press nobody is asked for. So it lands where a turn of its own would have landed it, and so on up to an
 * agent that is at work or to the conversation at the top. That one lands in the main tree under the sandbox's rules, as
 * its turn's close would, and its card asks the owner only where they hold it (until 2026-12-25 it always asked, in a
 * sandbox that lands everything by itself too). Not a parent whose last turn failed or was stopped (land-rest.ts), nor
 * into one that judges its children's work first. A clash with the main tree goes back to that parent, as its turn's own
 * would (settle/resolve-conflict.ts). Never throws: the land that brought this on went through, and one that
 * breaks here stays on that parent's card.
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
        if (!(await goesUp(services, parent, target))) {
            return;
        }
        const landed = await land(parent);
        services.logger.info({ conversationId: parentId, landed: landed.landed, changed: landed.changed }, "agents: work a resting agent took from its child went on from there");
        if (!landed.landed && resolvesAtOnce(target.kind === "main", parent)) {
            await resolveConflictNow(services, parentId, landed.conflicts);
        }
    } catch (error) {
        services.logger.warn({ err: error, conversationId: parentId }, "agents: work a resting agent took from its child could not go on, it waits on that agent's branch");
    }
};

/**
 * The same for a child whose turn just settled, where its own land put its work into a parent nothing wakes for it. Not
 * for one that failed or was stopped: such a turn lands nothing, and what an earlier one of its brought has had its close.
 */
export const carryOnSettled = async (services: CarryOnDeps, childId: string, land: RestingLand): Promise<void> => {
    const child = services.agents.entry(childId);
    const into = child !== undefined && isIsolated(child) && child.ending.kind === "idle" ? child.placement.landedInto : undefined;
    if (into !== undefined) {
        await carryOn(services, into, land);
    }
};
