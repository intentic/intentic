import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import type { LandByHandDeps, landByHandLeased } from "../land-by-hand.js";
import { landTargetOf } from "../land-target.js";
import { resolveConflictNow } from "../settle/resolve-conflict.js";
import { decideLanding, performLandingWrites, resolvesAtOnce } from "../turn-landing.js";

export interface Unpressed {
    // The turn's own answer to landing by itself, where it gave one.
    readonly autoLand?: boolean | undefined;
    // The close already decided this work, and said so where a rule held it: not said twice.
    readonly again?: true;
    readonly land: typeof landByHandLeased;
}

/**
 * Lands what a conversation at rest holds with nobody pressing: decided as its turn's close would have, landed as a
 * person's press is (land-by-hand.ts), and a clash with the main tree handed back to the conversation as the close's own
 * is (settle/resolve-conflict.ts). Undefined where the rules hold the work on its branch. The caller has asked whether it
 * may land at all (land-rest.ts).
 */
export const landUnpressed = async (
    services: LandByHandDeps,
    entry: IsolatedAgent,
    { autoLand, again, land }: Unpressed,
): Promise<LandResult | undefined> => {
    const span = entry.placement.repos.map(({ repo, base, landedTip }) => ({
        repo,
        from: landedTip ?? base,
        dir: services.agentWorktrees.worktreeDir(entry.id, repo),
    }));
    const target = await landTargetOf(services, entry);
    const decision = await decideLanding(services, target, entry, autoLand, span);
    const lands = decision.mode === "check";
    if (lands || again !== true) {
        performLandingWrites(services, entry.id, decision.writes);
    }
    if (!lands) {
        return undefined;
    }
    const landed = await land(services, entry, "check", "outstanding");
    if (!landed.landed && resolvesAtOnce(target.kind === "main", entry)) {
        await resolveConflictNow(services, entry.id, landed.conflicts);
    }
    return landed;
};
