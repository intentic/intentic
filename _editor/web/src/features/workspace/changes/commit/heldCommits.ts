import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { computed, type ComputedRef } from "vue";
import { sameScope, type ViewScope } from "../../../../app/workspaceScope";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";

// THE QUEUED COMMIT, AS THE SANDBOX HOLDS IT (contract schemas/git/queued-commit.ts). A Commit pressed before its
// message exists is the sandbox's to make now: it commits the moment the message is written, whoever is looking, and
// every window reads the same promise, a reloaded one and another device's included, from one list the sandbox pushes
// (`intents`). This is that list and the two presses on it; queuedCommit.ts decides when the panel queues, and its
// runner says how each one ended.

/** Whether the sandbox keeps a queued commit itself; otherwise this window does (queuedCommit.ts). */
// compat(daemon<1.454.0): the git.queueCommit route
export const heldCommitsOffered = (): boolean => supportsRoute(`git.queueCommit`);

/** Whether the sandbox takes a commit of work still landing, and stages it itself; without it the press waits for the land. */
// compat(daemon<1.469.0): the git.queueLandingCommit route
export const landingCommitsOffered = (): boolean => supportsRoute(`git.queueLandingCommit`);

const heldKey = (): unknown[] => rpcKey(`git.queuedCommits`);

/** Every queued commit the sandbox holds, in every copy, with how the recent ones ended; empty where none is offered. */
export const useHeldCommits = (): ComputedRef<readonly QueuedCommit[]> => {
    const { query } = useSandboxQuery({
        queryKey: computed(heldKey),
        queryFn: async () => (await sandboxRpc.git.queuedCommits({})).commits,
        enabled: computed(heldCommitsOffered),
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
const amend = (change: (commits: readonly QueuedCommit[]) => readonly QueuedCommit[]): void => {
    queryClient.setQueryData<readonly QueuedCommit[]>(heldKey(), (commits) => change(commits ?? []));
};

// One per copy: a queued one replaces whatever waited in the copy it was pressed in.
const put = (queued: QueuedCommit, view: ViewScope): void =>
    amend((commits) => [...commits.filter((commit) => commit.state === `committing` || !pressedIn(commit, view)), queued]);

/** Queues a commit of `repos` in `view` on `origin`'s message. */
export const queueHeldCommit = async (origin: string, view: ViewScope, repos: readonly string[]): Promise<void> =>
    put(await sandboxRpc.git.queueCommit({ origin, repos: [...repos] }, { context: { gitView: view } }), view);

/** Queues a commit in `view` of what `origin` is still landing, on `message`, or without one on `origin`'s own. */
export const queueLandingCommit = async (origin: string, view: ViewScope, message: string | undefined): Promise<void> =>
    put(await sandboxRpc.git.queueLandingCommit(message === undefined ? { origin } : { origin, message }, { context: { gitView: view } }), view);

/**
 * Takes back one still waiting, or puts away how one ended. One the sandbox would not drop (committing already, or the
 * connection gone) is still on its list, which is read again so the panel shows what stands: "Queued" back, or the
 * commit's own ending.
 */
export const dropHeldCommit = async (id: string): Promise<void> => {
    amend((commits) => commits.filter((commit) => commit.id !== id || commit.state === `committing`));
    try {
        await sandboxRpc.git.dropQueuedCommit({ id });
    } catch {
        await queryClient.invalidateQueries({ queryKey: heldKey() });
    }
};
