// The per-repository lock every write to a repo's main index, tree or worktree admin area takes, first come first
// served. Exclusive but for one pair: `derive`, the writers a land hands its tree to afterwards, write files git tracks
// and never the index, and `index`, the Changes panel's own staging, writes the index and never a file. So an `index`
// task runs beside a `derive` one, and past whatever waits for it: a chip pressed right after a land waited out the
// writers for 4 to 7 s of the owner's presses on 2026-12-22, though neither touches what the other writes. What the
// writers move after a chip took it is staged again before a commit may start (land/rederive.ts `afterDeriving`).

export type RepoLockMode = "exclusive" | "derive" | "index";

interface Waiter {
    readonly mode: RepoLockMode;
    readonly start: () => void;
}

interface Chain {
    // What holds the lock: nothing, one task of any mode, or a `derive` and an `index` side by side.
    readonly held: Set<RepoLockMode>;
    readonly waiting: Waiter[];
}

const beside = (held: ReadonlySet<RepoLockMode>, mode: RepoLockMode): boolean =>
    held.size === 0 || (held.size === 1 && ((mode === "index" && held.has("derive")) || (mode === "derive" && held.has("index"))));

export interface RepoLock {
    readonly run: <T>(repo: string, mode: RepoLockMode, task: () => Promise<T>) => Promise<T>;
    // Tasks holding the lock or waiting for it right now.
    readonly depth: (repo: string) => number;
}

export const createRepoLock = (): RepoLock => {
    const chains = new Map<string, Chain>();
    // Starts the task at the head, and an `index` one from anywhere while the writers are what holds it. An `index` task
    // passes the queue only then, and the writers' own run ends, so what it passed is never held off for good.
    const admit = (chain: Chain): void => {
        for (;;) {
            const at = chain.held.size === 1 && chain.held.has("derive") ? chain.waiting.findIndex(({ mode }) => mode === "index") : 0;
            const next = chain.waiting[at];
            if (next === undefined || !beside(chain.held, next.mode)) {
                return;
            }
            chain.waiting.splice(at, 1);
            chain.held.add(next.mode);
            next.start();
        }
    };
    return {
        depth: (repo) => {
            const chain = chains.get(repo);
            return chain === undefined ? 0 : chain.held.size + chain.waiting.length;
        },
        run: async (repo, mode, task) => {
            const chain = chains.get(repo) ?? { held: new Set<RepoLockMode>(), waiting: [] };
            chains.set(repo, chain);
            const { promise: turn, resolve: start } = Promise.withResolvers<void>();
            chain.waiting.push({ mode, start });
            admit(chain);
            await turn;
            try {
                return await task();
            } finally {
                chain.held.delete(mode);
                admit(chain);
                if (chain.held.size === 0 && chain.waiting.length === 0) {
                    chains.delete(repo);
                }
            }
        },
    };
};
