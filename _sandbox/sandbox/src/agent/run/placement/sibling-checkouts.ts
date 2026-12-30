import type { RepoBase } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { landTargetOf } from "../../../conversations/land/land-target.js";
import { isIsolated, type PersistedAgent, reposOf, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { overlaysDir } from "../../../conversations/worktrees/isolation.js";
import { recordedSiblings } from "../../../conversations/worktrees/siblings/sibling-repos.js";
import { scopedComposition } from "../../../conversations/worktrees/worktree-cone.js";
import { CheckoutSpaceRefused } from "../../../system/resources/storage/checkout-space.js";
import { checkpointWorktree } from "../../checkpoints/checkpoint-worktree.js";

// Gives a conversation a checkout of a repository it has only read so far (conversations/worktrees/siblings/): the
// worktree on its own branch, its record, the checkpoints a rewind goes by, and, where its turn is running, that turn's
// books. A spawned child's work goes into its parent's checkout, which only takes repositories it carries itself
// (land-target.ts), so the parent is given it first and the child's is cut from there.

export type CheckoutDeps = Pick<Services, "agents" | "agentWorktrees" | "conversations" | "config" | "logger" | "turnCheckpoints">;

type TakeRepos = (joined: readonly RepoBase[]) => Promise<void>;

// The turns running now, each with how it takes in a repository that joined under it.
const RUNNING = new Map<string, TakeRepos>();

/** Files how a conversation's running turn takes a repository in, until the returned release. */
export const turnTakesRepos = (conversationId: string, take: TakeRepos): (() => void) => {
    RUNNING.set(conversationId, take);
    return () => {
        if (RUNNING.get(conversationId) === take) {
            RUNNING.delete(conversationId);
        }
    };
};

/** The repositories a conversation reads from the main checkout and can still be given one of its own in. */
const siblingsOf = async (deps: Pick<Services, "config">, entry: PersistedAgent): Promise<string[]> => {
    const carried = new Set(reposOf(entry).map(({ repo }) => repo));
    return (await recordedSiblings(overlaysDir(deps.config.historyRoot, entry.id))).filter((repo) => !carried.has(repo));
};

/** A rewind to a message from before a repository joined puts it back to where it joined. Best-effort, as the checkpoints are. */
export const coverCheckpoints = async (deps: Pick<Services, "turnCheckpoints" | "logger">, conversationId: string, joined: readonly RepoBase[]): Promise<void> => {
    try {
        for (const [index, checkpoint] of await deps.turnCheckpoints.all(conversationId)) {
            if (checkpoint.kind !== "worktree") {
                continue;
            }
            const lacking = joined.filter(({ repo }) => !checkpoint.repos.some((held) => held.repo === repo));
            if (lacking.length > 0) {
                await deps.turnCheckpoints.record(conversationId, index, { kind: "worktree", repos: [...checkpoint.repos, ...lacking.map(({ repo, base }) => ({ repo, base }))] });
            }
        }
    } catch (error) {
        deps.logger.warn({ err: error, id: conversationId }, "anchors: a repository that joined was not added to earlier checkpoints");
    }
};

/** The conversation whose checkout this one's work goes into; undefined for one that lands on the main line. */
export const parentOf = async (deps: Pick<CheckoutDeps, "agents" | "agentWorktrees">, entry: PersistedAgent | undefined): Promise<PersistedAgent | undefined> => {
    const target = entry === undefined || !isIsolated(entry) ? undefined : await landTargetOf(deps, entry);
    return target?.kind === "parent" ? deps.agents.entry(target.parent) : undefined;
};

// Where a child's new checkouts are cut from: its parent's commits, once the parent carries the repositories too.
// Undefined for a conversation that follows the main line.
const parentBases = async (deps: CheckoutDeps, entry: PersistedAgent, repos: readonly string[]): Promise<RepoBase[] | undefined> => {
    const parent = (await parentOf(deps, entry))?.id;
    if (parent === undefined) {
        return undefined;
    }
    await giveCheckouts(deps, parent, repos);
    if (worktreeOf(entry)?.parent !== parent) {
        return undefined;
    }
    const carried = (worktreeOf(deps.agents.entry(parent))?.repos ?? []).filter(({ repo }) => repos.includes(repo));
    return deps.conversations.withLandLock(parent, () => checkpointWorktree(deps, parent, carried, `Agent: before ${entry.id} works here`));
};

/**
 * Checks these repositories out for a conversation that carries them only as siblings; those it already carries are
 * left as they are. Throws, with nothing written through to the main checkout, where one cannot be.
 */
export const giveCheckouts = async (deps: CheckoutDeps, conversationId: string, repos: readonly string[]): Promise<void> => {
    const lackedBy = (entry: PersistedAgent | undefined): string[] => repos.filter((repo) => !(entry === undefined ? [] : reposOf(entry)).some((held) => held.repo === repo));
    const asked = deps.agents.entry(conversationId);
    const wanted = lackedBy(asked);
    if (wanted.length === 0) {
        return;
    }
    const readable = asked === undefined ? [] : await siblingsOf(deps, asked);
    const refused = wanted.filter((repo) => !readable.includes(repo));
    if (asked === undefined || refused.length > 0) {
        throw new Error(`conversation ${conversationId} cannot carry ${refused.join(", ")}`);
    }
    const pinned = await parentBases(deps, asked, wanted);
    await deps.conversations.withLandLock(conversationId, async () => {
        // Asked again under the lock: another of the turn's calls may have been given it while this one waited.
        const entry = deps.agents.entry(conversationId);
        const due = lackedBy(entry);
        if (entry === undefined || due.length === 0) {
            return;
        }
        const recorded = reposOf(entry);
        const admittedAs = entry.identity.startedBy?.startsWith("agent:") === true ? null : undefined;
        const { repos: composed } = await deps.agentWorktrees.ensure(conversationId, recorded, pinned, true, undefined, undefined, undefined, admittedAs, undefined, due);
        const joined = composed.filter(({ repo }) => !recorded.some((held) => held.repo === repo));
        await deps.agents.recordWorktree(conversationId, [...reposOf(deps.agents.entry(conversationId) ?? entry), ...joined]);
        await coverCheckpoints(deps, conversationId, joined);
        await RUNNING.get(conversationId)?.(joined);
        const missing = due.filter((repo) => !joined.some((made) => made.repo === repo));
        if (missing.length > 0) {
            throw new Error(`${missing.join(", ")} has no commit a checkout could stand on`);
        }
    });
};

/**
 * Checks out for a child's parent every repository the parent only reads, ahead of a child composed for all of them, or
 * those of them its folders reach where its spawn named some (none, for a child that only answers). One that cannot be
 * costs the child's way back into the parent's checkout, not its turn, except for want of disk, which a child waits out
 * (child-disk-room.ts).
 */
export const giveParentAll = async (deps: CheckoutDeps, childId: string): Promise<void> => {
    const child = deps.agents.entry(childId);
    const parent = await parentOf(deps, child);
    const lacking = parent === undefined ? [] : scopedComposition(undefined, child?.identity.checkoutPaths, await siblingsOf(deps, parent));
    if (parent === undefined || lacking.length === 0) {
        return;
    }
    try {
        await giveCheckouts(deps, parent.id, lacking);
    } catch (error) {
        if (error instanceof CheckoutSpaceRefused) {
            throw error;
        }
        deps.logger.warn({ err: error, id: parent.id }, "agents: a parent could not be given every repository its child is checked out in");
    }
};
