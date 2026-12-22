import { sandboxShallowRef } from "@intentic/extension-api";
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
//
// A press is `asked` from the moment it is made until the sandbox answers: it waits for the chip's staging first, which
// takes seconds in a busy tree, and a press that changed nothing on screen for that long was pressed again.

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

/** The copy a queued commit was pressed in, as the panel names copies. */
export const scopeOf = (view: QueuedCommit[`view`]): ViewScope =>
    view?.agent !== undefined ? { agent: view.agent } : view?.branch !== undefined && view.repo !== undefined ? { branch: view.branch, repo: view.repo } : {};

/** Whether a queued commit was pressed in `view`. */
export const pressedIn = (commit: Pick<QueuedCommit, `view`>, view: ViewScope): boolean => sameScope(scopeOf(commit.view), view);

/** One still waiting for its message in `view`, the copy the panel shows. */
export const waitingIn = (commits: readonly QueuedCommit[], view: ViewScope): QueuedCommit | undefined =>
    commits.find((commit) => commit.state === `waiting` && pressedIn(commit, view));

/** One the sandbox is making now in `view`, past taking back. */
export const committingIn = (commits: readonly QueuedCommit[], view: ViewScope): QueuedCommit | undefined =>
    commits.find((commit) => commit.state === `committing` && pressedIn(commit, view));

/** Whether a queued commit has ended, one way or another. */
export const commitEnded = (commit: QueuedCommit): boolean => commit.state !== `waiting` && commit.state !== `committing`;

// The list as a press left it, before the push that says so has been read back.
const amend = (change: (commits: readonly QueuedCommit[]) => readonly QueuedCommit[]): void => {
    queryClient.setQueryData<readonly QueuedCommit[]>(heldKey(), (commits) => change(commits ?? []));
};

// One per copy: a queued one replaces whatever waited in the copy it was pressed in.
const put = (queued: QueuedCommit, view: ViewScope): void =>
    amend((commits) => [...commits.filter((commit) => commit.state === `committing` || !pressedIn(commit, view)), queued]);

/** A press the sandbox has not answered yet. */
export interface AskedCommit {
    readonly origin: string;
    readonly view: ViewScope;
    readonly landing: boolean;
}
interface Asking extends AskedCommit {
    /** Taken back before the answer came: what the sandbox queued for it is dropped as it arrives. */
    withdrawn: boolean;
}
const asking = sandboxShallowRef<Asking | undefined>(() => undefined);

/** The unanswered press in `view`. Reactive. */
export const askedIn = (view: ViewScope): AskedCommit | undefined => (asking.value !== undefined && sameScope(asking.value.view, view) ? asking.value : undefined);

/** Takes an unanswered press back, where `which` names it. */
export const withdrawAsked = (which: (asked: AskedCommit) => boolean): void => {
    if (asking.value !== undefined && which(asking.value)) {
        asking.value.withdrawn = true;
        asking.value = undefined;
    }
};

// One press from the click to its answer. `send` answers undefined when there was nothing to queue after all.
const ask = async (press: AskedCommit, send: () => Promise<QueuedCommit | undefined>): Promise<void> => {
    const mine: Asking = { ...press, withdrawn: false };
    asking.value = mine;
    try {
        const queued = await send();
        if (queued !== undefined && mine.withdrawn) {
            await dropHeldCommit(queued.id);
        } else if (queued !== undefined) {
            put(queued, press.view);
        }
    } catch (error) {
        // One taken back has nothing left to be told of.
        if (!mine.withdrawn) {
            throw error;
        }
    } finally {
        if (asking.value === mine) {
            asking.value = undefined;
        }
    }
};

/**
 * Queues a commit in `view` on `origin`'s message, of `repos` as they are staged: once `staged` says the chip's staging
 * is in the index, and not at all when git refused that, which the repository's row says.
 */
export const queueHeldCommit = (origin: string, view: ViewScope, repos: readonly string[], staged: () => Promise<boolean>): Promise<void> =>
    ask({ origin, view, landing: false }, async () =>
        (await staged()) ? sandboxRpc.git.queueCommit({ origin, repos: [...repos] }, { context: { gitView: view } }) : undefined,
    );

/** Queues a commit in `view` of what `origin` is still landing, on `message`, or without one on `origin`'s own. */
export const queueLandingCommit = (origin: string, view: ViewScope, message: string | undefined): Promise<void> =>
    ask({ origin, view, landing: true }, () =>
        sandboxRpc.git.queueLandingCommit(message === undefined ? { origin } : { origin, message }, { context: { gitView: view } }),
    );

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
