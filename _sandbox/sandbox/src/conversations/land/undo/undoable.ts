import type { IsolatedAgent, PersistedAgent } from "../../registry/agents-store.js";
import { isIsolated } from "../../registry/agents-store.js";
import { mainTreeRepos } from "../branch/branch-repos.js";

/** Whether this conversation's lands reach the main tree: a child's into its parent's checkout do not, nor do a branch's. */
export const landsInMainTree = (entry: IsolatedAgent): boolean => entry.placement.landedInto === undefined && mainTreeRepos(entry.placement).length > 0;

/**
 * Whether its card offers Undo, off the record alone: it has landed, and neither its own Undo nor a discard has taken all
 * of it out. What there is to undo is git's to say, as somebody asks (landed-updates.ts).
 */
export const undoable = (entry: PersistedAgent, presence: { readonly present: number } | undefined): boolean => {
    if (!isIsolated(entry) || !landsInMainTree(entry)) {
        return false;
    }
    const { undone } = entry.landing;
    return undone === undefined ? presence?.present !== 0 && entry.placement.repos.some(({ landedTip }) => landedTip !== undefined) : undone.left > 0;
};
