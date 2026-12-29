import { parentOfActor } from "../../auth/principal.js";
import type { IsolatedAgent, PersistedAgent } from "../registry/agents-store.js";
import type { ConversationActors } from "../actor/conversation-actors.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";

// WHERE A CONVERSATION'S FINISHED WORK GOES, and so what its branch is rebased onto. A conversation of its own lands in
// the main tree, under the sandbox's landing rules. A spawned child works for its parent the way the parent's in-process
// subagents do (the runtime's own Agent tool, editing the parent's checkout): its work goes into the parent's own
// checkout, and the whole family reaches the owner's tree through the parent's one land. Nothing of the landing rules
// applies on that way, since nothing reaches the owner's tree there; the parent's own land is what they judge. A parent
// working in the main tree takes it there, as its in-process subagents write there. A parent that cannot take it at all
// (archived, gone, on another machine, or without one of the child's repos) leaves the child to land as any conversation
// does; one whose checkout was put away passes it to the agent above it (landTargetOf).

export type LandTarget =
    // `ruled`: whether the sandbox's landing rules decide. Not for a child whose parent works in the main tree.
    | { readonly kind: "main"; readonly ruled: boolean }
    | { readonly kind: "parent"; readonly parent: string };

const OWN: LandTarget = { kind: "main", ruled: true };

// A parent that judges its children's work before it takes any: a home conversation (conversations/home/). Their work
// waits on their branches until it merges what it accepts (agent/subagents/child-held.ts mergeChild), instead of entering
// its checkout as each of their turns ends. Read by the land's decision (turn-landing.ts decideLanding) and the words a
// child's report carries (child-lands.ts childLandingWords).
export const holdsChildren = (parent: Pick<PersistedAgent, "identity"> | undefined): boolean => parent?.identity.home === true;

export interface LandTargetDeps {
    readonly agents: { readonly entry: (id: string) => PersistedAgent | undefined };
    readonly agentWorktrees: Pick<AgentWorktrees, "attached">;
}

// Where a conversation started by `parentId` and carrying `repos` lands, as the registry alone reads it.
const targetUnder = (agents: LandTargetDeps["agents"], parentId: string | undefined, repos: readonly { readonly repo: string }[]): LandTarget => {
    const parent = parentId === undefined ? undefined : agents.entry(parentId);
    if (parentId === undefined || parent === undefined || parent.archivedAt !== undefined) {
        return OWN;
    }
    if (parent.placement.kind === "main") {
        return { kind: "main", ruled: false };
    }
    // A runner's checkout is its own, on another machine; the one here is a mirror the runner resets at every turn.
    if (runnerOfParent(parent) !== undefined) {
        return OWN;
    }
    const carried = new Set(parent.placement.repos.map(({ repo }) => repo));
    return repos.every(({ repo }) => carried.has(repo)) ? { kind: "parent", parent: parentId } : OWN;
};

// The target as the registry alone reads it, with no git: what a report's words and a wait's answer are drawn from.
// A parent's checkout counts as there; landTargetOf asks git whether each repo of it is still attached.
// A turn a runner was sent goes nowhere there, its parent's checkout beside it included: the sandbox that sent it lands
// it. From 2026-12-28 a sent turn named the agent that asked for it, so a runner holding both wrote the child into the
// parent, with every main-line commit the parent's branch did not have yet, and cut the child from it. The same work then
// went home on both branches, each clashing with the main line, one child's until a person pressed Resolve (2026-12-29,
// sub-dew-8xpy).
export const recordedTargetOf = (agents: LandTargetDeps["agents"], child: IsolatedAgent): LandTarget =>
    child.placement.dispatched === true ? OWN : targetUnder(agents, parentOfActor(child.identity.startedBy), child.placement.repos);

// The runner a parent's turns run on, which is why its children land on their own: this sandbox cannot write into that
// checkout, so a child is cut from the main line and lands there under the landing rules, as any conversation's work
// does. The parent hears it as it spawns and beside each report (child-lands.ts runnerParentWords): the spawn tool's own
// words promise its checkout, and two children of one such parent sat on the owner's board as "ready to land" while the
// parent still counted on taking them (2026-12-07). Undefined for any other parent.
export const runnerOfParent = (parent: Pick<PersistedAgent, "placement" | "archivedAt"> | undefined): string | undefined =>
    parent === undefined || parent.archivedAt !== undefined || parent.placement.kind !== "worktree" ? undefined : parent.placement.runner;

const takesNow = async ({ agentWorktrees }: LandTargetDeps, parent: string, repos: readonly { readonly repo: string }[]): Promise<boolean> => {
    for (const { repo } of repos) {
        if (!(await agentWorktrees.attached(parent, repo))) {
            return false;
        }
    }
    return true;
};

/**
 * Where a conversation's work goes now. A parent whose own checkout was put away while it rested
 * (agent/subagents/checkouts/) has handed what it had to the agent above it, so a child's work follows it there: into the
 * nearest agent above that still has a checkout, or the tree that agent works in. It lands as any conversation's does
 * only once nobody above can take it. Until 2026-12-22 the first checkout missing sent it there at once, so the child of
 * a finished child asked the owner to land into their own tree what an agent two levels up was still working on.
 */
export const landTargetOf = async (deps: LandTargetDeps, child: IsolatedAgent): Promise<LandTarget> => {
    const { repos } = child.placement;
    const asked = new Set([child.id]);
    for (let target = recordedTargetOf(deps.agents, child); ; ) {
        // A record naming its own descendant as its parent ends the walk instead of looping.
        if (target.kind !== "parent" || asked.has(target.parent)) {
            return target.kind === "parent" ? OWN : target;
        }
        if (await takesNow(deps, target.parent, repos)) {
            return target;
        }
        asked.add(target.parent);
        target = targetUnder(deps.agents, parentOfActor(deps.agents.entry(target.parent)?.identity.startedBy), repos);
    }
};

// The parent a land writes into, for the land's own `into`; undefined for the main tree.
export const intoOf = (target: LandTarget): string | undefined => (target.kind === "parent" ? target.parent : undefined);

// What the branch is rebased onto before a turn and before a land. One cut from its parent's checkout follows that
// checkout while the parent can take its work, and stays where it stands once it cannot: rebased onto the main line, it
// would carry the parent's unlanded commits as its own. Every other branch follows the main line.
export type Upstream = { readonly kind: "main" } | { readonly kind: "parent"; readonly parent: string } | { readonly kind: "none" };

export const upstreamOf = (child: Pick<IsolatedAgent, "placement">, target: LandTarget): Upstream => {
    const cutFrom = child.placement.parent;
    if (cutFrom === undefined) {
        return { kind: "main" };
    }
    return target.kind === "parent" && target.parent === cutFrom ? { kind: "parent", parent: cutFrom } : { kind: "none" };
};

// Runs a sync or a land against the checkouts it moves: under the conversation's own land lease, and under its parent's
// too when it writes into or follows the parent's checkout, which the parent's own turn and land and every other child
// landing into it also write. Always its own first, then the parent's, so no two holders ever wait on each other. The
// parent's is held without its card showing `landing`: nothing of the parent's lands. On 2026-12-23 a subagent's finished
// work going in turned its resting parent's Land now into "Landing…" by itself, as though somebody had pressed it.
export const underLeases = <T>(
    conversations: Pick<ConversationActors, "withLandLease" | "withLandLock">,
    conversationId: string,
    parent: string | undefined,
    task: () => Promise<T>,
): Promise<T> => conversations.withLandLease(conversationId, () => (parent === undefined ? task() : conversations.withLandLock(parent, task)));

// The parent checkout an upstream follows, for the lease it is read and written under.
export const followedParent = (upstream: Upstream): string | undefined => (upstream.kind === "parent" ? upstream.parent : undefined);
