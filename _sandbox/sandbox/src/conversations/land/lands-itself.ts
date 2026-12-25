import { type AgentStanding, supervising } from "@intentic/sandbox-contract/models/agent-standing";
import { goesBySelf } from "@intentic/sandbox-contract/schemas/agent-next";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { parentOfActor } from "../../auth/principal.js";
import { landingVerdict, standing } from "../../rules/rules.js";
import { isIsolated, type PersistedAgent } from "../registry/agents-store.js";

// WORK NOBODY OWES A PRESS. A conversation at rest can take in work of the subagents it started. Where the sandbox lands
// finished work by itself, that work lands with the family: the turn their reports bring reads it, puts right what
// clashes, and lands it as it closes. Until 2026-12-25 the card asked for a press meanwhile: an orchestrator resting in
// Active read "Ready to accept" each time a worker finished, the owner pressed Accept twice on one that was going to
// land anyway, and each press put work into the main tree that its own next turn had not put together yet.

/**
 * Whether the sandbox lands this conversation's finished work in the main tree with nobody pressing anything, as a card
 * can say it: the verdict its turn's close reaches (turn-landing.ts decideLanding), read synchronously and without git.
 * False where only the close can tell (a rule that reads which paths were touched), and for a conversation whose work
 * goes elsewhere or by another answer (a child's into its parent, a home's by its owner).
 */
export const landsItself = (entry: PersistedAgent, rules: readonly Rule[]): boolean => {
    if (!isIsolated(entry) || entry.identity.home === true || parentOfActor(entry.identity.startedBy) !== undefined) {
        return false;
    }
    if (standing(rules, "agent.finished").some((rule) => (rule.when?.paths?.length ?? 0) > 0)) {
        return entry.postures.autoLand === true;
    }
    return landingVerdict(rules, { repos: entry.placement.repos.map(({ repo }) => repo), outcome: "clean" }, entry.postures.autoLand).land;
};

/**
 * Whether a turn that would land it is on its way: what it started still works and reports in a turn of its own, or it
 * goes by itself (a booked message). A watch on something outside is neither: it may be hours, and holds no work
 * (conversation-state.ts landWaits).
 */
export const landingComes = (card: Pick<AgentStanding, "scriptRuns" | "subagents" | "next">): boolean => supervising(card) || goesBySelf(card);
