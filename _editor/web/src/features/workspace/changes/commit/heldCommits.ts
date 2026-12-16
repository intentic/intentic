import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { computed, type ComputedRef } from "vue";
import { sameScope, type ViewScope } from "../../../../app/workspaceScope";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRouteAt } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { rpcKey, rpcKeyAt } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";

// THE QUEUED COMMIT, AS THE SANDBOX HOLDS IT (contract schemas/git/queued-commit.ts). A Commit pressed before its
// message exists is the sandbox's to make now: it commits the moment the message is written, whoever is looking, and
// every window reads the same promise, a reloaded one and another device's included, from one list the sandbox pushes
// (`intents`). This is that list and the two presses on it; queuedCommit.ts decides when the panel queues, and its
// runner says how each one ended.

/** Whether sandbox `at` (the active one, undefined) keeps a queued commit itself; otherwise this window does (queuedCommit.ts). */
// compat(daemon<1.454.0): the git.queueCommit route
export const heldCommitsOffered = (at: string | undefined): boolean => supportsRouteAt(at, `git.queueCommit`);

const heldKey = (at: string | undefined): unknown[] => (at === undefined ? rpcKey(`git.queuedCommits`) : rpcKeyAt(at, `git.queuedCommits`));

/** Every queued commit sandbox `at` holds, in every copy, with how the recent ones ended; empty where none is offered. */
export const useHeldCommits = (at: () => string | undefined): ComputedRef<readonly QueuedCommit[]> => {
    const { query } = useSandboxQuery({
        queryKey: computed(() => heldKey(at())),
        queryFn: async () => (await sandboxRpc.git.queuedCommits({}, { context: { at: at() } })).commits,
        enabled: computed(() => heldCommitsOffered(at())),
    });
    return computed(() => query.data.value ?? []);
};

// The copy a queued commit was pressed in, as the panel names copies.
const scopeOf = (view: QueuedCommit[`view`]): ViewScope =>
    view?.agent !== undefined ? { agent: view.agent } : view?.branch !== undefined && view.repo !== undefined ? { branch: view.branch, repo: view.repo } : {};

/** Whether a queued commit was pressed in `view`. */
export const pressedIn = (commit: QueuedCommit, view: ViewScope): boolean => sameScope(scopeOf(commit.view), view);

/** One still waiting for its message in `view`, the copy the panel shows. */
export const waitingIn = (commits: readonly QueuedCommit[], view: ViewScope): QueuedCommit | undefined =>
    commits.find((commit) => commit.state === `waiting` && pressedIn(commit, view));

/** Whether a queued commit has ended, one way or another. */
export const commitEnded = (commit: QueuedCommit): boolean => commit.state !== `waiting` && commit.state !== `committing`;

// The list as a press left it, before the push that says so has been read back.
const amend = (at: string | undefined, change: (commits: readonly QueuedCommit[]) => readonly QueuedCommit[]): void => {
    queryClient.setQueryData<readonly QueuedCommit[]>(heldKey(at), (commits) => change(commits ?? []));
};

/** Queues a commit of `repos` in `view` on `origin`'s message, in sandbox `at`; it replaces whatever waited in that copy. */
export const queueHeldCommit = async (at: string | undefined, origin: string, view: ViewScope, repos: readonly string[]): Promise<void> => {
    const queued = await sandboxRpc.git.queueCommit({ origin, repos: [...repos] }, { context: { at, gitView: view } });
    amend(at, (commits) => [...commits.filter((commit) => commit.state === `committing` || !pressedIn(commit, view)), queued]);
};

/**
 * Takes back one still waiting, or puts away how one ended. One the sandbox would not drop (committing already, or the
 * connection gone) is still on its list, which is read again so the panel shows what stands: "Queued" back, or the
 * commit's own ending.
 */
export const dropHeldCommit = async (at: string | undefined, id: string): Promise<void> => {
    amend(at, (commits) => commits.filter((commit) => commit.id !== id || commit.state === `committing`));
    try {
        await sandboxRpc.git.dropQueuedCommit({ id }, { context: { at } });
    } catch {
        await queryClient.invalidateQueries({ queryKey: heldKey(at) });
    }
};
