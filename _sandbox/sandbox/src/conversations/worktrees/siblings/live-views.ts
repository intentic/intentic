// The mount namespaces running turns hold, by the checkout they show at /work, so a repository checked out for a
// conversation while its turn runs appears in the view that turn already has (isolation.ts startMountAnchor).

export type Uncover = (repos: readonly string[]) => Promise<void>;

const VIEWS = new Map<string, Set<Uncover>>();

/** Files a namespace's way to uncover a sibling, until the returned release. */
export const holdView = (worktree: string, uncover: Uncover): (() => void) => {
    const held = VIEWS.get(worktree) ?? new Set();
    VIEWS.set(worktree, held.add(uncover));
    return () => {
        held.delete(uncover);
        if (held.size === 0 && VIEWS.get(worktree) === held) {
            VIEWS.delete(worktree);
        }
    };
};

export const viewIsLive = (worktree: string): boolean => VIEWS.has(worktree);

/** Shows these repositories' own checkouts in every live view of `worktree`; throws where one could not be. */
export const uncoverRepos = async (worktree: string, repos: readonly string[]): Promise<void> => {
    const held = VIEWS.get(worktree);
    if (held === undefined || repos.length === 0) {
        return;
    }
    await Promise.all(
        [...held].map(async (uncover) => {
            try {
                await uncover(repos);
            } catch (error) {
                // A namespace that ended meanwhile shows nobody anything.
                if (held.has(uncover)) {
                    throw error;
                }
            }
        }),
    );
};
