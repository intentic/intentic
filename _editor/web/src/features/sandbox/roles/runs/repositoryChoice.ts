import type { GrantChip } from "../../../../models/capabilities/grants";

// WHICH REPOSITORIES A ROLE'S CONVERSATIONS ARE CUT WITH, as its Runs on tab reads and writes it. Stored as nothing for
// every one, those added later included; else as the list of the ones in, which may be empty. A name on the list that is
// no repository now is kept as it is and counted nowhere.

/** The stored answer: undefined for every repository. */
export type Carried = readonly string[] | undefined;

/** The workspace's repositories, told apart by the answer, each side in the order they are listed in. */
export interface RepositorySplit {
    readonly held: readonly string[];
    readonly left: readonly string[];
}

export const splitRepositories = (repos: readonly string[], carried: Carried): RepositorySplit => ({
    held: carried === undefined ? repos : repos.filter((repo) => carried.includes(repo)),
    left: carried === undefined ? [] : repos.filter((repo) => !carried.includes(repo)),
});

/**
 * The answer with one repository put in or left out. Leaving one out of "every" names the rest, so one added later is
 * out too; putting the last one in is every repository again.
 */
export const withRepository = (repos: readonly string[], carried: Carried, repo: string, on: boolean): string[] | undefined => {
    const now = carried ?? repos;
    if (!on) {
        return now.filter((name) => name !== repo);
    }
    const next = [...new Set([...now, repo])];
    return repos.every((name) => next.includes(name)) ? undefined : next;
};

/** Up to this many repositories, each is drawn. Past it only the exception is: the side with fewer names, up to its share. */
export const EVERY_CHIP = 12;
const SIDE_CHIPS = 8;

/** What the row draws of a narrowed answer: the ones in, lit, and the ones left out, dimmed; and how many of a side are only counted. */
export interface RepositoryChips {
    readonly chips: readonly GrantChip[];
    readonly moreHeld: number;
    readonly moreLeft: number;
}

const heldChip = (repo: string): GrantChip => ({ key: repo, icon: `check`, word: repo, on: true });
const leftChip = (repo: string): GrantChip => ({ key: repo, icon: `minus`, word: repo, on: false });

export const repositoryChips = ({ held, left }: RepositorySplit): RepositoryChips => {
    if (held.length + left.length <= EVERY_CHIP) {
        return { chips: [...held.map(heldChip), ...left.map(leftChip)], moreHeld: 0, moreLeft: 0 };
    }
    return held.length <= left.length
        ? { chips: held.slice(0, SIDE_CHIPS).map(heldChip), moreHeld: Math.max(0, held.length - SIDE_CHIPS), moreLeft: 0 }
        : { chips: left.slice(0, SIDE_CHIPS).map(leftChip), moreHeld: 0, moreLeft: Math.max(0, left.length - SIDE_CHIPS) };
};

/** A checkout this big is worth leaving out of a conversation that does not need it: the Disk card's own line. */
export const LARGE_CHECKOUT = 1024 ** 3;

/** What one conversation's copy takes, the workspace's own included; undefined until every repository in it is measured. */
export const copyBytes = (held: readonly string[], bytes: ReadonlyMap<string, number>): number | undefined => {
    const sizes = [`root`, ...held].map((repo) => bytes.get(repo));
    return sizes.every((size) => size !== undefined) ? sizes.reduce((sum, size) => sum + size, 0) : undefined;
};
