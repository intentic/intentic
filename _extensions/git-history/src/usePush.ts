import { sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { followCommandRun } from "@intentic/sandbox-contract/policy/command-run";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch, type Ref } from "vue";
import { host } from "./host.js";
import { t } from "./i18n.js";
import { errorMessage } from "./useAsyncAction.js";

// PUSHING A BRANCH FROM THE HISTORY TAB, AND WHAT IT SAYS AFTER THE TAB IS GONE. A push runs the repository's pre-push
// hook, which can be a whole suite and take minutes, so it is followed as a run rather than awaited as one request. The
// tab is a document tab the reader closes and reopens at will; held there, the run's follower kept polling after the tab
// went, the hook's refusal landed in a ref nothing would draw again, and the reopened tab offered Push as if nothing
// were running. So the push and its verdict are kept here, per sandbox, for as long as the window lives.

// Between push-state reads: the extension hears no word from the daemon when the run moves, so it asks.
const PUSH_POLL_MS = 700;

/** A push in one repository, as this window knows it. */
export interface RepoPush {
    // The branch pressed; absent for a push a tab found already running (`attachPush`), whose branch pushState does
    // not name.
    readonly branch?: string | undefined;
    readonly running: boolean;
    // Why it did not go, in the tab's words, until a tab has shown it.
    readonly refusal?: string | undefined;
}

// Keyed by repository, not branch: the daemon runs one push per repository, and a second start while one runs joins
// it rather than pushing the other branch, so a repository with a push running has no Push to offer for any branch.
const pushes = sandboxShallowRef<Readonly<Record<string, RepoPush>>>(() => ({}));
// The repositories with a follower, and the signal that stops them all when the reader leaves the sandbox: past that
// point `rpc` reaches the next sandbox, whose same-named repository is somebody else's push.
const followers = sandboxValue(
    () => ({ repos: new Set<string>(), stop: new AbortController() }),
    (previous) => previous.stop.abort(),
);

// What runs once a push went: the tab's re-read of the branch list and the graph.
type Went = () => Promise<void>;
const nothing: Went = () => Promise.resolve();

const setPush = (repo: string, push: RepoPush | undefined): void => {
    const others = Object.fromEntries(Object.entries(pushes.value).filter(([key]) => key !== repo));
    pushes.value = push === undefined ? others : { ...others, [repo]: push };
};

const refusalOf = (run: PushRun | undefined): string =>
    run?.reason === undefined ? t(`useBranches.pushRefused`) : t(`useBranches.pushRefusedBecause`, { reason: run.reason });

// Follows one push to its verdict: `begin` starts it (or does nothing, for one already running), then its state is read
// until it settles. Every write is checked against the sandbox it began in.
const follow = async (repo: string, branch: string | undefined, begin: () => Promise<void>, went: Went): Promise<void> => {
    const scope = followers.value;
    const current = sandboxScopeGuard();
    scope.repos.add(repo);
    setPush(repo, { branch, running: true });
    try {
        await begin();
        const settled = await followCommandRun(() => host().sandbox.rpc.git.pushState({ repo }), {
            intervalMs: PUSH_POLL_MS,
            signal: scope.stop.signal,
            onError: (cause) => console.warn(`git-history: could not read the push's progress, asking again`, cause),
        });
        if (!current()) {
            return;
        }
        if (settled?.status === `passed`) {
            setPush(repo, undefined);
            void went();
            return;
        }
        setPush(repo, { branch, running: false, refusal: refusalOf(settled) });
    } catch (caught) {
        if (current()) {
            setPush(repo, { branch, running: false, refusal: errorMessage(caught, t(`useBranches.couldntPush`)) });
        }
    } finally {
        scope.repos.delete(repo);
    }
};

/** What a push in `repo` says now; reactive. */
export const pushOf = (repo: string): RepoPush | undefined => pushes.value[repo];

/**
 * Pushes `branch` and follows it to its verdict, whether or not a tab is still open by then; `went` runs once it went.
 * A press while this repository's push still runs is dropped, as the daemon would join it rather than push the branch.
 */
export const startPush = async (repo: string, branch: string, went: Went = nothing): Promise<void> => {
    if (followers.value.repos.has(repo)) {
        return;
    }
    const begin = async (): Promise<void> => {
        await host().sandbox.rpc.git.push({ repo, branch });
    };
    await follow(repo, branch, begin, went);
};

/**
 * A tab opening on `repo` asks the daemon whether a push is running there, and follows it if so: one this window
 * started before a reload, or one started from the Changes panel, either way a push the tab must not offer again.
 */
const attachPush = async (repo: string, went: Went = nothing): Promise<void> => {
    if (followers.value.repos.has(repo)) {
        return;
    }
    const current = sandboxScopeGuard();
    const run = await host()
        .sandbox.rpc.git.pushState({ repo })
        .catch((cause: Error) => {
            console.warn(`git-history: could not ask whether a push is running`, cause);
            return undefined;
        });
    // A press made while the read was out has its own follower by now.
    if (current() && run?.status === `running` && !followers.value.repos.has(repo)) {
        await follow(repo, undefined, () => Promise.resolve(), went);
    }
};

// A tab has drawn the refusal: from here on it is that tab's line, and the next tab opened does not say it again.
const takeRefusal = (repo: string): void => {
    if (pushes.value[repo]?.running === false) {
        setPush(repo, undefined);
    }
};

/**
 * One tab's view of its repository's push: whether one runs (and which branch it was pressed for), the refusal it
 * landed with, kept on this tab's line until the next push, and the press itself.
 */
export function usePush(repo: Ref<string>) {
    const api = host();
    const queryClient = useQueryClient();
    const refusal = ref<string | undefined>(undefined);
    const push = computed(() => pushOf(repo.value));

    // The branch list and the graph's ref decorations, keyed by the repository pressed in and read again once the push
    // went: the tab may be closed by then, the cache is not.
    const refreshAfter = (name: string): Went => {
        const keys = [api.sandbox.readKey(`git.branches`, { repo: name }), api.sandbox.key(`git-history`, `log`, name)];
        return async () => {
            await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        };
    };

    // Before the refusal watch, so a repository change clears the old line before the new repository's is taken.
    watch(
        repo,
        (name) => {
            refusal.value = undefined;
            void attachPush(name, refreshAfter(name));
        },
        { immediate: true },
    );
    watch(
        push,
        (now) => {
            if (now?.refusal !== undefined) {
                refusal.value = now.refusal;
                takeRefusal(repo.value);
            }
        },
        { immediate: true },
    );

    return {
        running: computed(() => push.value?.running === true),
        branch: computed(() => push.value?.branch),
        refusal: computed(() => refusal.value),
        push: (branch: string): Promise<void> => {
            refusal.value = undefined;
            return startPush(repo.value, branch, refreshAfter(repo.value));
        },
    };
}
