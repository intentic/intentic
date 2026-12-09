import { join } from "node:path";
import type { AgentTurn, RepoBase } from "@intentic/sandbox-contract/schemas/agent";
import type { RepoBranch } from "@intentic/sandbox-contract/schemas/shared";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { landTargetOf } from "../../conversations/land/land-target.js";
import { compactedSinceLastTurn, type Composition, isIsolated, type PersistedAgent, worktreeOf } from "../../conversations/registry/agents-store.js";
import type { ConversationWorktree } from "../../conversations/worktrees/worktrees.js";
import type { Services } from "../../composition.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { fencedComposition } from "../../conversations/worktrees/worktree-cone.js";
import { headSha } from "../../git/changes/changes.js";
import { isEmptyUnborn } from "../../git/remote/first-commit.js";
import { conversationFence } from "../../areas/area-scope.js";
import { checkpointWorktree } from "../checkpoints/checkpoint-worktree.js";
import { contextNote, outsideCheckoutNote, withBranchNote } from "./context-note.js";
import { warmCheckout } from "../../conversations/worktrees/build-outputs/warm-checkout.js";

// Composition is decided once, by the route, on the turn that creates the conversation's worktrees — the one moment it
// can still change what's checked out. No card, or none naming context, means everything. Static: the pick is a list on
// the card, not a model's reading of the message, so every chat on one card opens on the same tree. Described on the
// turn's preamble from the same record the route wrote, so the note and the tree can't disagree.

// What the conversation should carry, or undefined for everything. A named-but-missing card is undefined too:
// turnRole already denies that turn accounts and tools, so the tree may as well be the whole one.
export const decideComposition = async (services: Services, input: AgentTurn): Promise<Composition | undefined> => {
    if (input.actsAs === undefined) {
        return undefined;
    }
    const card = await services.roles.get(input.actsAs);
    if (card?.context === undefined) {
        return undefined;
    }
    return { role: card.id, repos: [...card.context.repos] };
};

// Whether two records name the same repos; bases move (pre-turn rebase) without the composition changing, so this is
// what decides a join/leave happened.
export const sameRepos = (before: readonly { readonly repo: string }[], after: readonly { readonly repo: string }[]): boolean =>
    before.length === after.length && before.every(({ repo }, index) => after[index]?.repo === repo);

const checkoutAdmissionOwner = (services: Services, id: string, requested: string | null | undefined): string | null | undefined =>
    services.agents.entry(id)?.identity.startedBy?.startsWith("agent:") === true ? null : requested;

const checkoutPathsOf = (entry: PersistedAgent | undefined): readonly string[] | undefined => entry?.identity.checkoutPaths;

// A spawned child's first checkout, cut from its parent's current work: the parent's remainder committed first, as a
// checkpoint is, and each of the child's repos pinned to the parent's commit, so the child reads what the parent reads,
// as the parent's in-process subagents do, and its work goes back onto the tree it was cut from (land-target.ts).
// Undefined for a conversation of its own, and for a child whose parent's checkout cannot take its work.
const parentCut = async (services: Services, entry: PersistedAgent | undefined, childId: string): Promise<{ parent: string; base: RepoBase[] } | undefined> => {
    if (entry === undefined || !isIsolated(entry)) {
        return undefined;
    }
    const target = await landTargetOf(services, entry);
    if (target.kind !== "parent") {
        return undefined;
    }
    const repos = worktreeOf(services.agents.entry(target.parent))?.repos ?? [];
    const base = await services.conversations.withLandLease(target.parent, () =>
        checkpointWorktree(services, target.parent, repos, `Agent: before starting ${childId}`),
    );
    // A repo the parent's checkout could not be read in is one the child could not land back into.
    return repos.length > 0 && base.length === repos.length ? { parent: target.parent, base } : undefined;
};

// A conversation started from a branch (`fromBranch`, the route refused what may not be): that repo's copy cut from the
// branch's tip, its checkout brought there first (which makes the local branch from origin's when only origin has it),
// and every other repo from the main line as any conversation's is. A full base list, since a partial one would leave the
// other repos out; not `worktreeBase`, which pins a workflow step and stops its rebase. Latched as `branches`.
const branchCut = async (services: Services, from: RepoBranch | undefined): Promise<OpeningCut | undefined> => {
    if (from === undefined) {
        return undefined;
    }
    const tip = await headSha(await services.branchCheckouts.refresh(from.repo, from.branch));
    if (tip === undefined) {
        return undefined;
    }
    const mainLine = (await services.agentWorktrees.snapshot()).filter(({ repo }) => repo !== from.repo);
    const base = from.repo === "root" ? [{ repo: from.repo, base: tip }, ...mainLine] : [...mainLine, { repo: from.repo, base: tip }];
    return { base, branches: [{ repo: from.repo, branch: from.branch }] };
};

// What an opening compose with no base of its own is cut from besides the main line: a spawned child's parent's work, or
// a branch it was started from.
interface OpeningCut {
    readonly base: RepoBase[];
    readonly parent?: string;
    readonly branches?: RepoBranch[];
}

const openingCut = async (services: Services, input: AgentTurn, entry: PersistedAgent | undefined, id: string, fromParent: boolean): Promise<OpeningCut | undefined> =>
    (fromParent ? await parentCut(services, entry, id) : undefined) ?? (await branchCut(services, input.fromBranch));

// Seeds the Cargo targets a checkout this call just made lacks, for a caller that asks (`warm`, a turn's own compose),
// unless it is a runner's mirror (which builds nothing here) or the shared-target prototype (cargo-warm.ts) lends them
// instead: its overlay mounts only over a target the checkout has not built into.
const warmNewCheckout = (
    services: Services,
    id: string,
    repos: readonly { readonly repo: string }[],
    made: { readonly opening: boolean; readonly mirror: boolean; readonly warm: boolean; readonly cut: OpeningCut | undefined },
): void => {
    if (!made.opening || made.mirror || !made.warm) {
        return;
    }
    const parent = made.cut?.parent;
    void (async () => {
        try {
            if ((await services.sandboxSettings.get()).sharedCargoTargets) {
                return;
            }
            const historyRoot = services.config.historyRoot;
            const { agentWorktrees, logger } = services;
            await warmCheckout(
                { historyRoot, worktreesRoot: join(historyRoot, "worktrees"), mainDir: agentWorktrees.mainDir, worktreeDir: agentWorktrees.worktreeDir, logger },
                {
                    checkouts: repos.map(({ repo }) => ({ repo, dir: agentWorktrees.worktreeDir(id, repo) })),
                    preferred: parent,
                    exclude: [id],
                    label: id,
                },
            );
        } catch (error) {
            services.logger.warn({ err: error, id }, "warm builds: could not start seeding a new checkout");
        }
    })();
};

// Brings the checkout to what the conversation carries, for both the local turn and the runner's mirror. The opening
// turn decides and records the composition; later turns reconcile the checkout to it. A spawned child with no base of its
// own opens on its parent's current work (`fromParent`): locally, and on a runner that pins its turns, which the runner
// then fetches as the child's branch; a runner without that opens it on the main line, since it rebases the branch onto
// its own copy of it (stream-agent.ts, runner-child-note.ts). A runner's mirror (`mirror`) builds nothing here, so only
// its files are priced against this sandbox's disk; the runner prices its own checkout, builds and all, against its own.
export const ensureComposedWorktree = async (
    services: Services,
    input: AgentTurn,
    conversationId: string,
    base: readonly { repo: string; base: string }[] | undefined,
    namespaced: boolean,
    { fromParent = false, mirror = false, warm, admissionOwner }: { readonly fromParent?: boolean; readonly mirror?: boolean; readonly warm?: boolean; readonly admissionOwner?: string | null } = {},
): Promise<ConversationWorktree> => {
    const entry = services.agents.entry(conversationId);
    const recorded = worktreeOf(entry)?.repos ?? [];
    const opening = recorded.length === 0;
    const composition = opening ? await decideComposition(services, input) : worktreeOf(entry)?.composition;
    const cut = opening && base === undefined ? await openingCut(services, input, entry, conversationId, fromParent) : undefined;
    // The conversation's own fence, from the areas its starter held. Resolved here rather than latched as folders,
    // so editing an area narrows an existing conversation's checkout on its next turn.
    const fence = conversationFence(await services.areas.list(), entry?.identity);
    const childAdmission = checkoutAdmissionOwner(services, conversationId, admissionOwner);
    const worktree = await services.agentWorktrees.ensure(conversationId, recorded, cut?.base ?? base, namespaced, composition?.repos, fence, !mirror, childAdmission, checkoutPathsOf(entry));
    // A new checkout that builds here starts from a target that already built, its parent's for a spawned child: in the
    // background, so the turn never waits on it (warm-checkout.ts).
    warmNewCheckout(services, conversationId, worktree.repos, { opening, mirror, warm: warm === true, cut });
    if (opening || !sameRepos(recorded, worktree.repos)) {
        const branches = cut?.branches;
        if (branches?.some(({ repo }) => !worktree.repos.some((composed) => composed.repo === repo)) === true) {
            throw new Error("The selected branch's repository is outside this conversation's checkout. Choose a role and area that include it before starting from that branch.");
        }
        await services.agents.recordWorktree(conversationId, worktree.repos, composition, cut?.parent, branches);
    }
    return worktree;
};

// Builds the note only for turns that owe it: the opening turn and the one after a compaction, when history can't carry
// it, and a home's fresh session (`fresh`, home-rollover.ts), which opens with none of it. Reads the just-recorded
// composition, so the note matches the tree the turn opens on.
export const contextNoteIfDue = (
    services: Pick<Services, "agents" | "workspace" | "roles" | "areas">,
    input: AgentTurn,
    entry: { readonly compactedTurn?: number | undefined } | undefined,
    conversationTurns: number,
    fresh = false,
): Promise<TurnNote | undefined> => {
    if (input.conversationId === undefined || (conversationTurns !== 0 && !fresh && !compactedSinceLastTurn(entry, conversationTurns))) {
        return Promise.resolve(undefined);
    }
    return contextNoteFor(services, input.conversationId);
};

// Live repos no checkout can carry, by why (context-note.ts outsideCheckoutNote). A repo git cannot read is said as
// such rather than failing the note. An unborn repo with an empty folder is not among them: composing the checkout gives
// it a first commit (first-commit.ts), and this note is read before that runs.
const uncomposable = async (root: string, live: readonly string[]): Promise<{ unborn: string[]; unreadable: string[] }> => {
    const unborn: string[] = [];
    const unreadable: string[] = [];
    for (const repo of live) {
        try {
            // one short read per nested repo, a handful at most
            if ((await headSha(join(root, repo))) === undefined && !(await isEmptyUnborn(join(root, repo)))) {
                unborn.push(repo);
            }
        } catch {
            // allow(silent-catch): a repo git cannot read is exactly what this list reports.
            unreadable.push(repo);
        }
    }
    return { unborn, unreadable };
};

// For a conversation that carries everything: what it still cannot, within its own fence. Read before the first turn
// composes the checkout, so it asks the repos themselves rather than the record, which the composition never names
// them in either way.
const outsideNoteFor = async (
    services: Pick<Services, "agents" | "workspace" | "areas">,
    conversationId: string,
    live: readonly string[],
): Promise<TurnNote | undefined> => {
    const { unborn, unreadable } = await uncomposable(services.workspace.root, live);
    if (unborn.length === 0 && unreadable.length === 0) {
        return undefined;
    }
    const reach = new Set(fencedComposition(conversationFence(await services.areas.list(), services.agents.entry(conversationId)?.identity), live));
    const within = (repos: readonly string[]): string[] => repos.filter((repo) => reach.has(repo));
    return within(unborn).length + within(unreadable).length === 0 ? undefined : outsideCheckoutNote(within(unborn), within(unreadable));
};

// The preamble's account of the composition, or of the folders an unnarrowed conversation still cannot carry;
// undefined when there is nothing to tell. The card is re-read for its label only — repos come from the record, so an
// edited card changes nothing here.
export const contextNoteFor = async (
    services: Pick<Services, "agents" | "workspace" | "roles" | "areas">,
    conversationId: string,
): Promise<TurnNote | undefined> =>
    withBranchNote(await compositionNoteFor(services, conversationId), worktreeOf(services.agents.entry(conversationId))?.branches ?? []);

const compositionNoteFor = async (
    services: Pick<Services, "agents" | "workspace" | "roles" | "areas">,
    conversationId: string,
): Promise<TurnNote | undefined> => {
    const composition = worktreeOf(services.agents.entry(conversationId))?.composition;
    const live = await discoverRepos(services.workspace.root);
    if (composition === undefined) {
        return outsideNoteFor(services, conversationId, live);
    }
    const card = composition.role === undefined ? undefined : await services.roles.get(composition.role);
    return contextNote({
        role: card?.label ?? composition.role,
        carried: composition.repos.filter((repo) => live.includes(repo)),
        absent: live.filter((repo) => !composition.repos.includes(repo)),
        missing: composition.repos.filter((repo) => !live.includes(repo)),
    });
};
