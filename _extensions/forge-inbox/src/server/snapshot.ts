import { ciFixBase, fnvDigest, latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import type { Item, ItemAgent, RepoState, Snapshot } from "../wire.js";
import type { State } from "./state.js";

/* WHAT THE VIEW, THE BADGE AND THE AGENT'S TOOLS READ: the last round's items joined with the agent on each. The agent is
   found the way Product health and the Pipelines board find theirs, by the id derived from what it answers (`fixBase`),
   never by a store of who started what: the roster is the record. An item an automation woke on is joined by the
   conversation that wake opened instead, when no press started one; a failing run the Pipelines board shows is joined to
   that board's own fix agent, which is the one fix control for it. */

/** The conversation id every attempt at an item derives from: two FNV digests of its id (repository, kind and number),
 *  so an item never needs a table to find its agent, and attempt 2 onward is `<base>_<n>` (the contract's fixAttemptId). */
export const fixBase = (itemId: string): string => `forge-${fnvDigest(itemId)}${fnvDigest(`forge:${itemId}`)}`;

const agentFrom = (agent: AgentSummary, attempt: number): ItemAgent => {
    const { kind, label, hint, said, failure, files } = fixStance(agent);
    return { conversationId: agent.id, attempt, stance: kind, label, hint, said, failure, files };
};

const agentOf = (item: Item, roster: readonly AgentSummary[], state: State): ItemAgent | undefined => {
    const latest = latestFixAttempt(fixBase(item.id), roster);
    if (latest !== undefined) {
        return agentFrom(latest.agent, latest.attempt);
    }
    const wokenId = state.woken[item.id];
    const woken = wokenId === undefined ? undefined : roster.find((agent) => agent.id === wokenId);
    return woken === undefined ? undefined : agentFrom(woken, 1);
};

// The Pipelines board's fix agent on the failing run it shows for this pull request's head, found by that board's own id.
const pipelinesOf = (item: Item, roster: readonly AgentSummary[], known: readonly string[]): Item[`pipelines`] => {
    if (item.pipelines === undefined) {
        return undefined;
    }
    const latest = latestFixAttempt(ciFixBase(item.repo, item.pipelines.runId, known), roster);
    return latest === undefined ? item.pipelines : { ...item.pipelines, agent: agentFrom(latest.agent, latest.attempt) };
};

const joined = (item: Item, roster: readonly AgentSummary[], known: readonly string[], state: State): Item => ({
    ...item,
    agent: agentOf(item, roster, state),
    pipelines: pipelinesOf(item, roster, known),
});

// A repository somebody left the dependency alerts off for is not asked about.
const asked = (state: State, repo: RepoState): RepoState => (state.leftOff.includes(repo.repo) ? { ...repo, off: undefined } : repo);

/** The snapshot for the repositories mapped now; a repository no longer mapped is not shown. */
export const snapshotOf = (state: State, roster: readonly AgentSummary[], repos: readonly string[]): Snapshot => {
    const live = new Set(repos);
    const known = roster.map((agent) => agent.id);
    const listed = Object.entries(state.items)
        .filter(([repo]) => live.has(repo))
        .flatMap(([, items]) => items);
    const listedIds = new Set(listed.map((item) => item.id));
    // An item closed from here and not listed open again since.
    const closed = Object.values(state.closed).filter((item) => live.has(item.repo) && !listedIds.has(item.id));
    return {
        repos: repos.flatMap((repo) => (state.repos[repo] === undefined ? [] : [asked(state, state.repos[repo])])),
        items: [...listed, ...closed].map((item) => joined(item, roster, known, state)),
    };
};

/** One item of the snapshot by id, joined like the rest. */
export const itemIn = (state: State, roster: readonly AgentSummary[], id: string): Item | undefined => {
    const held =
        Object.values(state.items)
            .flat()
            .find((item) => item.id === id) ?? state.closed[id];
    return held === undefined ? undefined : joined(held, roster, roster.map((agent) => agent.id), state);
};
