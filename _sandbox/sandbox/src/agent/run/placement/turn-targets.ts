import { escapeRegExp } from "@intentic/base/escape";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { reposOf } from "../../../conversations/registry/agents-store.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { discoverRepos } from "../../../workspace/layout/repo-discovery.js";
import { jailReasonOf } from "./jail-placement.js";
import { giveParentAll, parentOf } from "./sibling-checkouts.js";

// WHICH REPOSITORIES A TURN'S CHECKOUT IS COMPOSED FOR, the rest being read from the main checkout until it writes in one
// (conversations/worktrees/siblings/). A guess that only decides when a checkout is made, never what the turn may reach:
// a repository missed here is checked out at the first write into it.

// The conversations whose landed work says where work here goes, newest first, and how many of them have to have landed
// in a repository for a new one to open on it unasked.
const RECENT = 20;
const USUAL_SHARE = 1 / 4;

/** The repositories a turn's own words name, as a path or by themselves. */
export const namedRepos = (input: Pick<AgentTurn, "prompt" | "mentions" | "editorContext" | "startIn" | "fromBranch">, root: string, live: readonly string[]): string[] => {
    const words = [input.prompt, ...(input.mentions ?? []), input.editorContext?.file ?? "", input.startIn ?? ""].join("\n");
    return live.filter((repo) => {
        const path = new RegExp(String.raw`(?<![\w./-])(?:\./|${escapeRegExp(root)}/)?${escapeRegExp(repo)}(?![\w-]|\.\w)`, "iu");
        return input.fromBranch?.repo === repo || path.test(words);
    });
};

/** The repositories recent work landed in, or undefined where nothing landed yet to say. */
export const usualRepos = (agents: Pick<Services["agents"], "ids" | "entry">, live: readonly string[]): string[] | undefined => {
    const landings = agents
        .ids()
        .flatMap((id) => {
            const entry = agents.entry(id);
            const landed = entry === undefined ? [] : reposOf(entry).filter(({ landedAt }) => landedAt !== undefined);
            return landed.length === 0 ? [] : [{ at: Math.max(...landed.map(({ landedAt }) => landedAt ?? 0)), repos: new Set(landed.map(({ repo }) => repo)) }];
        })
        .toSorted((a, b) => b.at - a.at)
        .slice(0, RECENT);
    return landings.length === 0 ? undefined : live.filter((repo) => landings.filter(({ repos }) => repos.has(repo)).length >= landings.length * USUAL_SHARE);
};

export type TargetServices = Pick<
    Services,
    "agents" | "agentWorktrees" | "config" | "conversations" | "logger" | "members" | "orgPolicy" | "ownerEmail" | "sealHouse" | "services" | "turnCheckpoints" | "turnIsolation" | "workspace"
>;
type TargetTurn = AgentTurn & Partial<Pick<RoutedTurn, "owner" | "runAs">>;

// Whether the turn's view can show a repository read-only and be given a checkout of it as it runs: Claude Code in a
// plain mount namespace, whose tool calls the daemon meets before they run (sibling-hooks.ts). A jail's view is fixed once
// built, a runner composes its own, and a workflow step stays on its run's snapshot, which main moves away from.
const opensAsItGoes = async (services: TargetServices, input: TargetTurn, conversationId: string): Promise<boolean> => {
    if (input.worktreeBase !== undefined || input.agent === undefined || input.harness === undefined) {
        return false;
    }
    if (capabilitiesOf(input.agent, input.harness).runtime !== "claude-code" || !(await services.turnIsolation.available())) {
        return false;
    }
    const also = { people: input.owner === undefined ? [] : [input.owner.email], services: input.runAs === undefined ? [] : [input.runAs] };
    return (await jailReasonOf(services, conversationId, also)) === undefined;
};

/**
 * What to compose this turn's checkout for: the repositories its message names and, as a conversation opens on a message
 * naming none, the ones work here usually lands in. Undefined for all of them. A spawned child's checkout holds nothing
 * its parent's does not, or its work could not go back there: a child that opens repositories as it goes leaves the
 * others to that, and for one that needs them all the parent is given them first.
 */
export const turnTargets = async (services: TargetServices, input: TargetTurn, conversationId: string): Promise<readonly string[] | undefined> => {
    if (!(await opensAsItGoes(services, input, conversationId))) {
        await giveParentAll(services, conversationId);
        return undefined;
    }
    const entry = services.agents.entry(conversationId);
    const parent = await parentOf(services, entry);
    const live = await discoverRepos(services.workspace.root);
    const named = namedRepos(input, services.workspace.root, live);
    const opening = entry === undefined || reposOf(entry).length === 0;
    const targets = opening && named.length === 0 ? usualRepos(services.agents, live) : named;
    if (parent === undefined || targets === undefined) {
        // A child's repositories are its parent's whatever the workspace holds, so one with nothing to go by still is.
        return parent === undefined ? targets : [];
    }
    const carried = new Set(reposOf(parent).map(({ repo }) => repo));
    return targets.filter((repo) => carried.has(repo));
};
