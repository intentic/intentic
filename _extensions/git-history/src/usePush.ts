import { operationKey, sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import { followCommandRun } from "@intentic/sandbox-contract/policy/command-run";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, watch, type Ref } from "vue";
import { host } from "./host.js";
import { t } from "./i18n.js";
import { errorMessage } from "./useAsyncAction.js";

// PUSHING A BRANCH FROM THE HISTORY TAB, AND WHAT IT SAYS AFTER THE TAB IS GONE. A push runs the repository's pre-push
// hook, which can be a whole suite and take minutes, so it is followed as a run rather than awaited as one request. The
// tab is a document tab the reader closes and reopens at will; held there, the run's follower kept polling after the tab
// went, the hook's refusal landed in a ref nothing would draw again, and the reopened tab offered Push as if nothing
// were running. So the push is a run of the editor's operations ledger (`api.operations`), per repository and sandbox:
// a reopened tab, or another window, finds it running and offers no second one, and a verdict that lands while no tab
// is open reaches the reader as a receipt and waits on the next tab's line.

// Between push-state reads: the extension hears no word from the daemon when the run moves, so it asks.
const PUSH_POLL_MS = 700;

/** A push in one repository, as the ledger holds it. */
export interface RepoPush {
    // The branch pressed; absent for a push a tab found already running (`attachPush`), whose branch pushState does
    // not name.
    readonly branch?: string | undefined;
    readonly running: boolean;
    // Why it did not go, in the tab's words, until a tab has shown it and closed.
    readonly refusal?: string | undefined;
}

// Keyed by repository, not branch: the daemon runs one push per repository, and a second start while one runs joins
// it rather than pushing the other branch, so a repository with a push running has no Push to offer for any branch.
// The run answers the state the push settled in, or nothing once it was let go (`followers`). The branch is its tag.
const PUSH = operationKey<PushRun | undefined>()((repo: string) => `push/${encodeURIComponent(repo)}`);

// The signal that stops every follower when the reader leaves the sandbox: past that point `rpc` reaches the next
// sandbox, whose same-named repository is somebody else's push.
const followers = sandboxValue(
    () => new AbortController(),
    (previous) => previous.abort(),
);

// What runs once a push went: the tab's re-read of the branch list and the graph.
type Went = () => Promise<void>;
const nothing: Went = () => Promise.resolve();

const refusalOf = (run: PushRun): string =>
    run.reason === undefined ? t(`useBranches.pushRefused`) : t(`useBranches.pushRefusedBecause`, { reason: run.reason });

// Follows one push to its verdict as the repository's run: `begin` starts it (or does nothing, for one already
// running), then its state is read until it settles. A refusal fails the run with its words; a push let go when the
// reader left the sandbox ends with nothing, and says nothing. A press while the repository's push runs is refused.
const follow = async (repo: string, branch: string | undefined, begin: () => Promise<void>, went: Went): Promise<void> => {
    const stop = followers.value.signal;
    const current = sandboxScopeGuard();
    await host().operations.start(PUSH(repo), {
        what: branch === undefined ? t(`usePush.pushing`) : t(`usePush.pushingBranch`, { branch }),
        tag: branch,
        failed: (error) => ({ title: error.message }),
        done: () => (branch === undefined ? t(`usePush.pushFinished`) : t(`usePush.pushed`, { branch })),
        quietWhen: (settled) => settled === undefined,
        task: async () => {
            try {
                await begin();
            } catch (caught) {
                if (!current()) {
                    return undefined;
                }
                throw new Error(errorMessage(caught, t(`useBranches.couldntPush`)), { cause: caught });
            }
            const settled = await followCommandRun(() => host().sandbox.rpc.git.pushState({ repo }), {
                intervalMs: PUSH_POLL_MS,
                signal: stop,
                onError: (cause) => console.warn(`git-history: could not read the push's progress, asking again`, cause),
            });
            if (settled === undefined || !current()) {
                return undefined;
            }
            if (settled.status !== `passed`) {
                throw new Error(refusalOf(settled));
            }
            void went();
            return settled;
        },
    });
};

/** What a push in `repo` says now; reactive. A push that went says nothing. */
export const pushOf = (repo: string): RepoPush | undefined => {
    const run = host().operations.at(PUSH(repo));
    if (run === undefined || run.state === `done`) {
        return undefined;
    }
    return { branch: run.tag, running: run.state === `running`, refusal: run.state === `failed` ? run.failure?.title : undefined };
};

/**
 * Pushes `branch` and follows it to its verdict, whether or not a tab is still open by then; `went` runs once it went.
 * A press while this repository's push still runs is refused, as the daemon would join it rather than push the branch.
 */
export const startPush = (repo: string, branch: string, went: Went = nothing): Promise<void> =>
    follow(
        repo,
        branch,
        async () => {
            await host().sandbox.rpc.git.push({ repo, branch });
        },
        went,
    );

/**
 * A tab opening on `repo` asks the daemon whether a push is running there, and follows it if so: one started before a
 * reload, or from the Changes panel, either way a push the tab must not offer again. One the ledger already follows (a
 * press made while the read was out, or another window's) refuses this one.
 */
const attachPush = async (repo: string, went: Went = nothing): Promise<void> => {
    if (host().operations.at(PUSH(repo))?.state === `running`) {
        return;
    }
    const current = sandboxScopeGuard();
    const run = await host()
        .sandbox.rpc.git.pushState({ repo })
        .catch((cause: Error) => {
            console.warn(`git-history: could not ask whether a push is running`, cause);
            return undefined;
        });
    if (current() && run?.status === `running`) {
        await follow(repo, undefined, () => Promise.resolve(), went);
    }
};

/**
 * One tab's view of its repository's push: whether one runs (and which branch it was pressed for), the refusal it
 * landed with, kept on the line of every tab open on the repository until the next push or until they have all closed,
 * and the press itself.
 */
export function usePush(repo: Ref<string>) {
    const api = host();
    const queryClient = useQueryClient();
    const push = api.operations.use(() => PUSH(repo.value));

    // The branch list and the graph's ref decorations, keyed by the repository pressed in and read again once the push
    // went: the tab may be closed by then, the cache is not.
    const refreshAfter = (name: string): Went => {
        const keys = [api.sandbox.readKey(`git.branches`, { repo: name }), api.sandbox.key(`git-history`, `log`, name)];
        return async () => {
            await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        };
    };

    watch(repo, (name) => void attachPush(name, refreshAfter(name)), { immediate: true });

    return {
        running: push.busy,
        branch: computed(() => push.run.value?.tag),
        refusal: computed(() => (push.run.value?.state === `failed` ? push.failure.value?.title : undefined)),
        push: (branch: string): Promise<void> => startPush(repo.value, branch, refreshAfter(repo.value)),
    };
}
