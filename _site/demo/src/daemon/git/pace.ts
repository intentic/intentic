import { pushRuntime } from "../runtimePush";
import { viewKey } from "./gitView";

// HOW LONG GIT TAKES. The demo's lands, reads and commits are over as they are pressed, which leaves nothing to look at
// between two states: the wait for a land, a message still being written, a queued commit going, the read after a commit.
//
// `?pace=real` (kept in `sessionStorage['intentic.demo.pace']`, `?pace=none` clears it) takes a working sandbox's time
// for each, so the Changes panel can be watched from a land to its commit. `?pace=refuses` does the same and has git
// refuse the commit, as a pre-commit hook would.

const STORAGE_KEY = `intentic.demo.pace`;
const PACES = [`real`, `refuses`] as const;

const takeAsked = (): (typeof PACES)[number] | undefined => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`pace`);
    if (asked !== null) {
        url.searchParams.delete(`pace`);
        window.history.replaceState(window.history.state, ``, url);
        window.sessionStorage.setItem(STORAGE_KEY, asked);
    }
    const kept = window.sessionStorage.getItem(STORAGE_KEY);
    return PACES.find((pace) => pace === kept);
};
const pace = takeAsked();

/** Whether git takes its time on this page. */
export const paced = pace !== undefined;

/** Milliseconds each step takes: a review read, an index move, a land, its message, a commit, a queue's request. */
export const PACE = { read: 900, move: 500, land: 3_000, message: 5_000, commit: 2_500, queue: 300 } as const;

/** What git says instead of committing, under `?pace=refuses`. */
export const refusal = pace === `refuses` ? `pre-commit: lint found 2 problems in src/lib/checkout.ts` : undefined;

/** `run` after `ms` where git takes its time; at once, and synchronously, where it does not. */
export const inTime = <T>(ms: number, run: () => T): T | Promise<T> =>
    paced ? new Promise<T>((resolve, reject) => setTimeout(() => {
        try {
            resolve(run());
        } catch (error) {
            reject(error as Error);
        }
    }, ms)) : run();

const going = new Map<string, readonly string[]>();

/** The repositories a commit is running in now, in the copy being asked about (GitChanges.committing). */
export const committingNow = (): readonly string[] => going.get(viewKey()) ?? [];

/** Says a commit is running in `repos` of the copy being asked about, to every window; answers how to say it ended. */
export const committingIn = (repos: readonly string[]): (() => void) => {
    const key = viewKey();
    going.set(key, [...(going.get(key) ?? []), ...repos]);
    pushRuntime(`landings`, `git-runs`);
    return () => {
        going.set(key, (going.get(key) ?? []).filter((repo) => !repos.includes(repo)));
        pushRuntime(`landings`, `git-runs`);
    };
};
